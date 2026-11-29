import { validateDrawings } from './drawings.js';
export const POLICY = 'chart-v1';
export const COLORS = ['#475be8', '#c57926', '#a34c9c', '#29877e', '#bd515d', '#69758d'];

export function intervals(dataset) {
  if (dataset.frequency === 'intraday') return ['native', 'daily', 'weekly', 'monthly'];
  if (dataset.frequency === 'daily') return ['native', 'weekly', 'monthly'];
  return ['native'];
}

export function defaultSettings() {
  return { interval: 'native', type: 'line', scale: 'linear', indicators: [] };
}

export function validateSettings(dataset, input = defaultSettings()) {
  if (!input || typeof input !== 'object') throw new Error('차트 설정을 확인해 주세요.');
  const { interval, type, scale, indicators } = input;
  if (!intervals(dataset).includes(interval)) throw new Error('원본 빈도에서 만들 수 없는 봉 주기입니다.');
  const types = dataset.kind === 'ohlcv' ? ['line', 'candles', 'bars'] : ['line', 'points', 'columns'];
  if (!types.includes(type)) throw new Error('이 데이터셋에서 지원하지 않는 차트형입니다.');
  if (!['linear', 'log'].includes(scale)) throw new Error('지원하지 않는 축입니다.');
  if (!Array.isArray(indicators) || indicators.length > 12) throw new Error('지표는 최대 12개까지 사용할 수 있습니다.');
  const ids = new Set();
  const normalized = indicators.map(indicator => {
    if (!indicator || typeof indicator.id !== 'string' || !/^[\w-]{1,100}$/.test(indicator.id) || ids.has(indicator.id)) throw new Error('지표 ID가 잘못되었거나 중복됐습니다.');
    ids.add(indicator.id);
    if (!['sma', 'ema', 'bollinger', 'channel'].includes(indicator.kind) || indicator.version !== POLICY) throw new Error('지원하지 않는 지표 버전입니다.');
    if (!Number.isInteger(indicator.period) || indicator.period < 1 || indicator.period > 1000) throw new Error('지표 기간은 1~1,000 사이 정수로 입력해 주세요.');
    const fields = dataset.kind === 'ohlcv' ? ['open', 'high', 'low', 'close'] : ['value'];
    if (!fields.includes(indicator.field)) throw new Error('사용할 수 없는 입력 필드입니다.');
    if (indicator.kind === 'channel' && dataset.kind !== 'ohlcv') throw new Error('Price Channel은 고가·저가가 있는 OHLCV 데이터가 필요합니다.');
    if (typeof indicator.visible !== 'boolean' || !['overlay', 'separate'].includes(indicator.panel)) throw new Error('지표 표시 설정을 확인해 주세요.');
    if (!/^#[0-9a-fA-F]{6}$/.test(indicator.color)) throw new Error('잘못된 지표 색상입니다.');
    const result = {
      id: indicator.id, kind: indicator.kind, version: POLICY, period: indicator.period,
      field: indicator.field, visible: indicator.visible, panel: indicator.panel, color: indicator.color,
    };
    if (indicator.kind === 'bollinger') {
      if (!Number.isFinite(indicator.deviations) || indicator.deviations <= 0 || indicator.deviations > 10) throw new Error('표준편차 배수는 0보다 크고 10 이하여야 합니다.');
      result.deviations = indicator.deviations;
    }
    if (indicator.kind === 'channel') {
      if (typeof indicator.includeCurrent !== 'boolean') throw new Error('현재 봉 포함 여부를 지정해 주세요.');
      result.includeCurrent = indicator.includeCurrent;
    }
    return result;
  });
  return { interval, type, scale, indicators: normalized, ...(input.drawings !== undefined ? { drawings: validateDrawings(input.drawings) } : {}) };
}

function decimalParts(value) {
  const [integer, fraction = ''] = value.split('.');
  return { integer: BigInt(integer + fraction), scale: fraction.length };
}

function compare(a, b) {
  const left = decimalParts(a), right = decimalParts(b);
  const scale = Math.max(left.scale, right.scale);
  const x = left.integer * 10n ** BigInt(scale - left.scale);
  const y = right.integer * 10n ** BigInt(scale - right.scale);
  return x < y ? -1 : x > y ? 1 : 0;
}

function sumDecimals(values) {
  if (values.some(value => value === null)) return null;
  const parts = values.map(decimalParts);
  const scale = Math.max(...parts.map(part => part.scale));
  const total = parts.reduce((sum, part) => sum + part.integer * 10n ** BigInt(scale - part.scale), 0n);
  const text = total.toString().padStart(scale + 1, '0');
  return scale ? `${text.slice(0, -scale)}.${text.slice(-scale)}` : text;
}

function bucket(period, interval) {
  if (interval === 'monthly') return period.slice(0, 7) + '-01';
  if (interval === 'weekly') {
    const day = new Date(`${period}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
    return day.toISOString().slice(0, 10);
  }
  return period;
}

/** Uses the stored trading date, including overnight sessions, for calendar buckets. */
export function aggregate(dataset, observations, interval) {
  if (!intervals(dataset).includes(interval)) throw new Error('지원하지 않는 봉 주기입니다.');
  const ordered = [...observations].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const groups = new Map();
  for (const row of ordered) {
    const key = interval === 'native' ? `${row.period}/${row.observedAt}` : bucket(row.period, interval);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(rows => {
    const valid = rows.filter(row => row.status === 'observed');
    const incomplete = rows.some(row => !['observed', 'closed'].includes(row.status));
    const last = rows.at(-1);
    const result = {
      period: interval === 'native' ? last.period : bucket(last.period, interval),
      observedAt: last.observedAt, startPeriod: rows[0].period, endPeriod: last.period,
      status: incomplete ? 'missing' : valid.length ? 'observed' : 'closed', values: null,
      sources: rows.map(row => ({ id: row.id, revision: row.revision, rawReference: row.rawReference,
        publishedAt: row.publishedAt, receivedAt: row.receivedAt })),
    };
    if (result.status !== 'observed') return result;
    if (dataset.kind === 'ohlcv') {
      result.values = {
        open: valid[0].values.open,
        high: valid.reduce((value, row) => compare(value, row.values.high) >= 0 ? value : row.values.high, valid[0].values.high),
        low: valid.reduce((value, row) => compare(value, row.values.low) <= 0 ? value : row.values.low, valid[0].values.low),
        close: valid.at(-1).values.close,
        volume: sumDecimals(valid.map(row => row.values.volume)),
      };
    } else result.values = { value: valid.at(-1).values.value };
    return result;
  });
}

export function numberValue(bar, field) {
  if (bar?.status !== 'observed' || bar.values?.[field] == null) return null;
  const value = Number(bar.values[field]);
  if (!Number.isFinite(value)) throw new Error('차트 숫자 범위를 초과한 값이 있습니다. 원본 표를 확인해 주세요.');
  return value;
}

/** Chart-only floating-point outputs; original/aggregated decimals stay strings. */
export function calculateIndicator(bars, indicator) {
  const lines = indicator.kind === 'bollinger' || indicator.kind === 'channel'
    ? { upper: [], middle: [], lower: [] } : { value: [] };
  let window = [];
  let ema = null;
  for (const bar of bars) {
    const value = numberValue(bar, indicator.field);
    if (value === null) {
      window = []; ema = null;
      for (const line of Object.values(lines)) line.push(null);
      continue;
    }
    const point = indicator.kind === 'channel'
      ? { high: numberValue(bar, 'high'), low: numberValue(bar, 'low') } : value;
    const excludesCurrent = indicator.kind === 'channel' && !indicator.includeCurrent;
    if (!excludesCurrent) window.push(point);
    if (window.length > indicator.period) window.shift();
    if (window.length < indicator.period) {
      for (const line of Object.values(lines)) line.push(null);
    } else if (indicator.kind === 'channel') {
      const upper = Math.max(...window.map(item => item.high));
      const lower = Math.min(...window.map(item => item.low));
      lines.upper.push(upper); lines.lower.push(lower); lines.middle.push((upper + lower) / 2);
    } else {
      // Centered mean/variance avoids cancellation for prices with small variation.
      const base = window[0];
      const mean = base + window.reduce((sum, item) => sum + (item - base), 0) / window.length;
      if (indicator.kind === 'sma') lines.value.push(mean);
      if (indicator.kind === 'ema') {
        ema = ema === null ? mean : ema + 2 / (indicator.period + 1) * (value - ema);
        lines.value.push(ema);
      }
      if (indicator.kind === 'bollinger') {
        const deviation = Math.sqrt(window.reduce((sum, item) => sum + (item - mean) ** 2, 0) / window.length);
        lines.middle.push(mean);
        lines.upper.push(mean + indicator.deviations * deviation);
        lines.lower.push(mean - indicator.deviations * deviation);
      }
    }
    if (excludesCurrent) {
      window.push(point);
      if (window.length > indicator.period) window.shift();
    }
  }
  for (const line of Object.values(lines)) if (line.some(value => value !== null && !Number.isFinite(value))) throw new Error('지표 계산 범위를 초과했습니다.');
  return { ...indicator, lines };
}

export function prepareChart(dataset, observations, input) {
  const settings = validateSettings(dataset, input);
  const bars = aggregate(dataset, observations, settings.interval);
  return { bars, settings, indicators: settings.indicators.map(indicator => calculateIndicator(bars, indicator)) };
}

export function indicatorLabel(indicator) {
  const labels = { sma: 'SMA', ema: 'EMA', bollinger: 'Bollinger', channel: 'Price Channel' };
  return `${labels[indicator.kind]} ${indicator.period}${indicator.kind === 'bollinger' ? ` × ${indicator.deviations}` : ''}`;
}

export function rangeStart(bars, range) {
  if (range === 'all' || !bars.length) return 0;
  const days = { '1m': 30, '3m': 90, '1y': 365 }[range];
  const end = Date.parse(`${bars.at(-1).endPeriod}T00:00:00Z`);
  const index = bars.findIndex(bar => Date.parse(`${bar.endPeriod}T00:00:00Z`) >= end - days * 86400000);
  return Math.max(0, index);
}
