import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDataset, validateObservation, appendObservation, seriesAsOf } from '../src/data/contract.js';

const base = {
  id: 'synthetic', name: 'Synthetic fixture', market: 'TEST', providerCode: 'TEST',
  unit: 'USD', calendar: 'fixture-calendar', sessionBoundary: '00:00', sourceId: 'fixture',
  transformVersion: 'raw-v1', assetClass: 'equity', kind: 'ohlcv', frequency: 'daily',
  method: 'manual', adjustment: 'raw', rights: 'user-owned', revision: 1,
  precision: 4, allowNegative: false, allowZero: false, timeZone: 'UTC',
};
const bar = {
  id: 'bar-1', sourceId: 'fixture', rawReference: 'fixture/bar-1.json', datasetId: 'synthetic',
  datasetRevision: 1, period: '2026-11-20', observedAt: '2026-11-20T00:00:00Z',
  publishedAt: '2026-11-20T01:00:00Z', receivedAt: '2026-11-20T02:00:00Z',
  revision: 1, status: 'observed', values: { open: '100', high: '110', low: '90', close: '105', volume: null },
};

test('four asset contracts preserve units, identity and decimal values', () => {
  const examples = [
    [base, bar],
    [{ ...base, assetClass: 'future', kind: 'settlement', contractMonth: '2026-12', allowNegative: true }, { ...bar, values: { value: '-10.125' } }],
    [{ ...base, assetClass: 'rate', kind: 'scalar', unit: '%', allowZero: true }, { ...bar, values: { value: '0' } }],
    [{ ...base, assetClass: 'economic', kind: 'release', frequency: 'monthly', seasonalAdjustment: 'adjusted', unit: 'index' }, { ...bar, values: { value: '123.4567' } }],
  ];
  for (const [dataset, observation] of examples) {
    assert.deepEqual(validateDataset(dataset), dataset);
    assert.deepEqual(validateObservation(dataset, observation), observation);
  }
});

test('revisions preserve original values and public information cutoffs', () => {
  const first = appendObservation([], base, bar);
  const correction = { ...bar, id: 'bar-2', revision: 2, publishedAt: '2026-11-21T01:00:00Z', receivedAt: '2026-11-21T02:00:00Z', values: { ...bar.values, close: '106' } };
  const history = appendObservation(first, base, correction);
  assert.equal(first.length, 1);
  assert.equal(history[0].values.close, '105');
  assert.equal(seriesAsOf(history, base.id, '2026-11-20T03:00:00Z')[0].values.close, '105');
  assert.equal(seriesAsOf(history, base.id, '2026-11-21T03:00:00Z')[0].values.close, '106');
  assert.deepEqual(appendObservation(history, base, correction), history);
  assert.throws(() => appendObservation(history, base, { ...correction, status: 'closed', values: null }), /conflict/);
  assert.throws(() => appendObservation(first, base, { ...correction, revision: 3 }), /Revision/);
});

test('missing, closed, unreleased and failed never become zero', () => {
  for (const status of ['missing', 'closed', 'unreleased', 'failed']) {
    assert.equal(validateObservation(base, { ...bar, status, values: null }).values, null);
    assert.throws(() => validateObservation(base, { ...bar, status }), /null/);
  }
});

test('invalid dates, precision, OHLC, source and versions are rejected', () => {
  for (const change of [
    { period: '2026-02-30' }, { observedAt: '2026-11-20T25:00:00Z' },
    { sourceId: 'other' }, { datasetRevision: 2 },
    { values: { ...bar.values, high: '99' } },
    { values: { ...bar.values, close: 105 } },
    { values: { ...bar.values, close: '105.00001' } },
    { values: { ...bar.values, volume: '-1' } },
  ]) assert.throws(() => validateObservation(base, { ...bar, ...change }));
});

test('future contracts and continuous series require explicit identities', () => {
  assert.throws(() => validateDataset({ ...base, assetClass: 'future' }), /Contract/);
  assert.throws(() => validateDataset({ ...base, assetClass: 'future', adjustment: 'continuous' }), /rollRule/);
  assert.equal(validateDataset({ ...base, assetClass: 'future', adjustment: 'continuous', rollRule: 'fixture roll', connectionRule: 'unadjusted' }).adjustment, 'continuous');
});

test('unknown publication time uses receipt and high precision is compared exactly', () => {
  assert.deepEqual(seriesAsOf([{ ...bar, publishedAt: null }], base.id, '2026-11-20T01:00:00Z'), []);
  const values = { open: '9007199254740993', high: '9007199254740993', low: '9007199254740992', close: '9007199254740994', volume: null };
  assert.throws(() => validateObservation(base, { ...bar, values }), /OHLC/);
});
