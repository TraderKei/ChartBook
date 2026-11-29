import test from 'node:test';
import assert from 'node:assert/strict';
import { previewCsv } from '../src/data/csv-preview.js';
import { ecbUsdDataset } from '../src/data/adapters/ecb.js';
const bytes = value => new TextEncoder().encode(value);
const head = 'period,observedAt,value\n';
const row = '2025-01-02,2025-01-02T00:00:00Z,1.025\n';

test('CSV preview preserves decimal strings and input definition without storing anything', () => {
  const before = structuredClone(ecbUsdDataset);
  const result = previewCsv(ecbUsdDataset, 1, bytes(head + row));
  assert.equal(result.valid, true); assert.equal(result.count, 1);
  assert.equal(result.samples[0].values.value, '1.025');
  assert.deepEqual(ecbUsdDataset, before);
  assert.throws(() => previewCsv(ecbUsdDataset, 2, bytes(head + row)), /changed/);
  assert.throws(() => previewCsv({...ecbUsdDataset, active:false}, 1, bytes(head + row)), /inactive/);
});
test('preview rejects invalid numbers, timestamps, precision and OHLC before import', () => {
  for (const replacement of ['bad', '-1.025', '1.123456789012345678901234567890123']) {
    assert.equal(previewCsv(ecbUsdDataset,1,bytes(head + row.replace('1.025', replacement))).valid,false);
  }
  assert.equal(previewCsv(ecbUsdDataset,1,bytes(head + row.replace('2025-01-02T00:00:00Z','bad'))).valid,false);
  const ohlc = {...ecbUsdDataset,kind:'ohlcv'};
  const result = previewCsv(ohlc,1,bytes('period,observedAt,open,high,low,close,volume\n2025-01-02,2025-01-02T00:00:00Z,10,9,8,10,1'));
  assert.equal(result.valid,false); assert.match(result.errors[0],/CSV record 2.*OHLC/);
});
test('preview bounds samples/errors and enforces the target storage row limit', () => {
  const valid = previewCsv(ecbUsdDataset,1,bytes(head + row.repeat(30)));
  assert.equal(valid.count,30); assert.equal(valid.samples.length,10);
  const invalid = previewCsv(ecbUsdDataset,1,bytes(head + row.replace('1.025','bad').repeat(30)));
  assert.equal(invalid.errorCount,30); assert.equal(invalid.errors.length,20);
  assert.equal(previewCsv(ecbUsdDataset,1,bytes(head + row.repeat(1001)),1000).valid,false);
  assert.equal(previewCsv(ecbUsdDataset,1,bytes(head)).valid,false);
  assert.equal(previewCsv(ecbUsdDataset,1,new Uint8Array([255])).valid,false);
});
