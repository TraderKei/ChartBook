import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, calculateIndicator, prepareChart, defaultSettings, validateSettings, POLICY } from '../src/chart/engine.js';
import { ChartbookStore } from '../src/data/store.js';
import { WorkspaceRepository } from '../src/data/workspace.js';
import { ecbUsdDataset } from '../src/data/adapters/ecb.js';

const scalar = { kind: 'scalar', frequency: 'daily' };
const ohlcv = { kind: 'ohlcv', frequency: 'daily' };
const rows = values => values.map((value, i) => ({ id: `r${i}`, revision: 1,
  period: `2026-01-${String(i + 5).padStart(2,'0')}`, observedAt: `2026-01-${String(i + 5).padStart(2,'0')}T00:00:00Z`,
  status: value === null ? 'missing' : 'observed', values: value === null ? null : { value: String(value) },
}));
const study = (kind, extra = {}) => ({ id: 'study', kind, period: 3, field: 'value', version: POLICY, visible: true, panel: 'overlay', color: '#123456', ...extra });

test('SMA, seeded EMA and population Bollinger match hand calculations', () => {
  const bars = rows([1,2,3,6,9]);
  const sma = calculateIndicator(bars, study('sma')).lines.value;
  assert.deepEqual(sma.slice(0,3), [null,null,2]);
  assert.ok(Math.abs(sma[3] - 11/3) < 1e-12);
  assert.equal(sma[4], 6);
  assert.deepEqual(calculateIndicator(bars, study('ema')).lines.value, [null,null,2,4,6.5]);
  const bb = calculateIndicator(bars, study('bollinger', { deviations: 2 })).lines;
  assert.equal(bb.middle[2], 2);
  assert.ok(Math.abs(bb.upper[2] - (2 + 2 * Math.sqrt(2/3))) < 1e-12);
  assert.ok(Math.abs(bb.lower[2] - (2 - 2 * Math.sqrt(2/3))) < 1e-12);
  const singleton = calculateIndicator(rows([7]), study('bollinger', { period: 1, deviations: 2 })).lines;
  assert.deepEqual(singleton, { upper: [7], middle: [7], lower: [7] });
});

test('missing observations reset warmup and future observations never change previous indicators', () => {
  const bars = rows([1,2,3,null,10,11,12,13]);
  for (const kind of ['sma','ema','bollinger']) {
    const indicator = study(kind, { deviations: 2 });
    const full = calculateIndicator(bars, indicator).lines;
    const prefix = calculateIndicator(bars.slice(0,7), indicator).lines;
    for (const key of Object.keys(full)) {
      assert.deepEqual(full[key].slice(0,7), prefix[key]);
      assert.deepEqual(full[key].slice(3,6), [null,null,null]);
    }
  }
});

test('Price Channel can exclude current bar without look-ahead', () => {
  const bars = rows([1,2,3,4]).map((row,i) => ({ ...row, values: { close: String(i+1), high: String(i+3), low: String(i) } }));
  const included = calculateIndicator(bars, study('channel', { field: 'close', period: 2, includeCurrent: true })).lines;
  const excluded = calculateIndicator(bars, study('channel', { field: 'close', period: 2, includeCurrent: false })).lines;
  assert.deepEqual(included.upper, [null,4,5,6]);
  assert.deepEqual(excluded.upper, [null,null,4,5]);
  assert.deepEqual(excluded.lower, [null,null,0,1]);
});

test('weekly OHLCV aggregation preserves decimal precision, volume and provenance', () => {
  const input = rows([1,2]).map((row,i) => ({ ...row, values: {
    open: '9007199254740993.00', high: `9007199254740993.0${i+1}`, low: '9007199254740992.99',
    close: `9007199254740993.0${i}`, volume: i ? '0.20' : '0.10',
  } }));
  const [bar] = aggregate(ohlcv, input, 'weekly');
  assert.deepEqual(bar.values, { open: '9007199254740993.00', high: '9007199254740993.02', low: '9007199254740992.99', close: '9007199254740993.01', volume: '0.30' });
  assert.equal(bar.period, '2026-01-05');
  assert.equal(bar.sources.length, 2);
  input[0].values.volume = null;
  assert.equal(aggregate(ohlcv, input, 'monthly')[0].values.volume, null);
});

test('aggregation uses calendar boundaries and does not bridge explicit missing data', () => {
  const input = rows([1,2,3]);
  input[0].period = '2025-12-31'; input[0].observedAt = '2025-12-31T00:00:00Z';
  input[1].period = '2026-01-01'; input[1].observedAt = '2026-01-01T00:00:00Z';
  assert.equal(aggregate(scalar, input, 'weekly')[0].period, '2025-12-29');
  assert.deepEqual(aggregate(scalar, input, 'monthly').map(bar => bar.values.value), ['1','3']);
  assert.equal(aggregate(scalar, rows([1,null,3]), 'weekly')[0].status, 'missing');
  const closed = rows([1,null,3]); closed[1].status = 'closed';
  assert.equal(aggregate(scalar, closed, 'weekly')[0].values.value, '3');
});

test('settings reject unsupported fields, frequencies, periods and policy versions', () => {
  for (const indicator of [study('channel'), study('sma', { period: 0 }), study('ema', { version: 'future' }), study('bollinger', { deviations: 0 })]) {
    assert.throws(() => validateSettings(scalar, { ...defaultSettings(), indicators: [indicator] }));
  }
  assert.throws(() => validateSettings({ ...scalar, frequency: 'monthly' }, { ...defaultSettings(), interval: 'weekly' }));
  assert.throws(() => validateSettings(scalar, { ...defaultSettings(), type: 'candles' }));
  const model = prepareChart(scalar, rows([1,2,3,4]), { ...defaultSettings(), indicators: [study('ema')] });
  assert.equal(model.indicators[0].lines.value.at(-1), 3);
});

test('card settings persist independently and invalid updates leave workspace unchanged', t => {
  const store = new ChartbookStore(':memory:'); t.after(() => store.close());
  store.saveDataset('create', ecbUsdDataset);
  const repo = new WorkspaceRepository(store);
  const chart = { ...defaultSettings(), indicators: [study('sma')] };
  const request = { commandId: 'settings', expectedRevision: 0, categories: [{ id: 'cat', name: 'FX', archived: false,
    items: [{ id: 'one', datasetId: ecbUsdDataset.id, range: '1m', chart }, { id: 'two', datasetId: ecbUsdDataset.id, range: 'all' }],
  }] };
  repo.save(request);
  assert.deepEqual(new WorkspaceRepository(store).read().categories[0].items[0].chart, chart);
  assert.equal(repo.read().categories[0].items[1].chart, undefined);
  request.categories[0].items[0].chart.indicators[0].period = -1;
  assert.throws(() => repo.save({ ...request, commandId: 'bad', expectedRevision: 1 }));
  assert.equal(repo.read().revision, 1);
});
