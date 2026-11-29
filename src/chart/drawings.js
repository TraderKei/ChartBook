export const barKey = (bar, interval) => interval === 'native' ? bar.observedAt : bar.period;
export const axisValue = (value, scale) => scale === 'log' ? Math.log(value) : value;
export const fromAxis = (value, scale) => scale === 'log' ? Math.exp(value) : value;

export function validateDrawings(input) {
  if (!Array.isArray(input) || input.length > 100) throw new Error('그리기는 카드당 100개까지 저장합니다.');
  const ids = new Set();
  return input.map(d => {
    if (!d || typeof d.id !== 'string' || !/^[\w-]{1,100}$/.test(d.id) || ids.has(d.id)) throw new Error('잘못된 그리기 ID입니다.');
    ids.add(d.id);
    if (d.version !== 1 || !['line','channel'].includes(d.kind) || d.axis !== 'price' ||
        !['native','daily','weekly','monthly'].includes(d.interval) || !['linear','log'].includes(d.scale) ||
        typeof d.transform !== 'string' || d.transform.length > 200 || typeof d.adjustment !== 'string' || d.adjustment.length > 100 ||
        !/^#[0-9a-fA-F]{6}$/.test(d.color) || !Number.isInteger(d.width) || d.width < 1 || d.width > 6 ||
        !['none','left','right','both'].includes(d.extend)) throw new Error('그리기 설정이 잘못되었습니다.');
    if (!Array.isArray(d.points) || d.points.length !== (d.kind === 'line' ? 2 : 3)) throw new Error('그리기 좌표 수가 잘못되었습니다.');
    const points = d.points.map(p => {
      if (!p || typeof p.key !== 'string' || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z)?$/.test(p.key) || !Number.isFinite(Date.parse(p.key)) ||
          typeof p.value !== 'number' || !Number.isFinite(p.value) || (d.scale === 'log' && p.value <= 0)) throw new Error('그리기 좌표가 잘못되었습니다.');
      return { key: p.key, value: p.value };
    });
    if (points[0].key === points[1].key) throw new Error('기준선의 두 점은 서로 다른 봉을 선택해 주세요.');
    return { id:d.id, version:1, kind:d.kind, axis:'price', interval:d.interval, scale:d.scale,
      transform:d.transform, adjustment:d.adjustment, color:d.color, width:d.width, extend:d.extend, points };
  });
}

export function drawingStatus(d, model, dataset) {
  if (d.interval !== model.settings.interval || d.scale !== model.settings.scale || d.transform !== dataset.transformVersion || d.adjustment !== dataset.adjustment) return '주기·축·변환 기준이 달라 숨김';
  if (d.points.some(p => !model.bars.some(b => barKey(b,d.interval) === p.key && b.status === 'observed'))) return '기준 봉 없음 · 확인 필요';
  return '';
}

export function resolvePoints(d, bars) {
  return d.points.map(p => ({ index: bars.findIndex(b => barKey(b,d.interval) === p.key), value: axisValue(p.value,d.scale) }));
}

// Translation is in bar positions and transformed price units, never pixels.
export function translateDrawing(d, bars, shift, delta) {
  const resolved = resolvePoints(d,bars);
  if (resolved.some(p => p.index < 0 || p.index + shift < 0 || p.index + shift >= bars.length || bars[p.index + shift].status !== 'observed')) return null;
  const moved = { ...d, points: resolved.map(p => ({ key:barKey(bars[p.index + shift],d.interval), value:fromAxis(p.value + delta,d.scale) })) };
  try { return validateDrawings([moved])[0]; } catch { return null; }
}

export function segments(d, bars, first, last) {
  const [a,b,c] = resolvePoints(d,bars);
  if (a.index < 0 || b.index < 0 || a.index === b.index) return [];
  const slope = (b.value - a.value)/(b.index-a.index);
  const lo = Math.min(a.index,b.index), hi = Math.max(a.index,b.index);
  const start = ['left','both'].includes(d.extend) ? Math.min(first,lo) : lo;
  const end = ['right','both'].includes(d.extend) ? Math.max(last,hi) : hi;
  const base = index => a.value + slope*(index-a.index);
  const offsets = c ? [0,c.value-base(c.index)] : [0];
  return offsets.map(offset => [{index:start,value:base(start)+offset},{index:end,value:base(end)+offset}]);
}
