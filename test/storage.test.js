import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ChartbookStore } from '../src/data/store.js';
import { importManual, importCsv, collectEcb } from '../src/data/imports.js';
import { parseCsv } from '../src/data/csv.js';
import { ecbUsdDataset } from '../src/data/adapters/ecb.js';

const dataset = { ...ecbUsdDataset, id: 'test-rate', name: 'Synthetic rate', method: 'manual', sourceId: 'fixture', rights: 'user-owned' };
const observation = { period: '2025-01-02', observedAt: '2025-01-02T00:00:00Z', publishedAt: '2025-01-02T16:00:00Z', status: 'observed', values: { value: '1.025' } };
const input = rows => ({ requestId: 'input-1', datasetId: dataset.id, datasetRevision: 1, rows });

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'chartbook-test-'));
  const path = join(folder, 'test.sqlite');
  const store = new ChartbookStore(path);
  t.after(() => { store.close(); rmSync(folder, { recursive: true, force: true }); });
  store.saveDataset('create', dataset);
  return { store, path };
}

test('dataset revisions, search, deactivation and stale editor protection', t => {
  const { store } = setup(t);
  const updated = { ...dataset, name: 'Renamed rate', active: false, revision: 2 };
  store.saveDataset('rename', updated, 1);
  assert.equal(store.datasets({ query: 'renamed' }).length, 1);
  assert.equal(store.datasets({ active: true }).length, 0);
  assert.equal(store.datasetHistory(dataset.id).length, 2);
  assert.equal(store.saveDataset('rename', updated, 1).revision, 2);
  assert.throws(() => store.saveDataset('stale', updated, 1), /revision conflict/);
  assert.throws(() => store.saveDataset('semantic', { ...updated, unit: '%', revision: 3 }, 2), /new dataset/);
  assert.throws(() => importManual(store, { ...input([observation]), datasetRevision: 2 }), /inactive/);
});

test('committed data and receipts are visible in a new process', t => {
  const { store, path } = setup(t);
  const receipt = importManual(store, input([observation]));
  assert.equal(receipt.status, 'completed');
  const process = spawnSync(globalThis.process.execPath, ['src/cli.js', 'series', dataset.id], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', env: { ...globalThis.process.env, CHARTBOOK_DB: path },
  });
  assert.equal(process.status, 0, process.stderr);
  assert.equal(JSON.parse(process.stdout)[0].values.value, '1.025');
  const second = new ChartbookStore(path);
  try { assert.deepEqual(second.receipt('input-1'), receipt); }
  finally { second.close(); }
});

test('same request and new request duplicates preserve one observation and raw bytes', t => {
  const { store } = setup(t);
  const bytes = Buffer.from('\uFEFFperiod,observedAt,publishedAt,value\r\n2025-01-02,2025-01-02T00:00:00Z,2025-01-02T16:00:00Z,"1.025"\r\n');
  const request = { requestId: 'csv-1', datasetId: dataset.id, datasetRevision: 1, bytes };
  const receipt = importCsv(store, request);
  assert.equal(receipt.inserted, 1);
  assert.deepEqual(store.raw(receipt.rawHash), bytes);
  assert.deepEqual(importCsv(store, request), receipt);
  assert.equal(importCsv(store, { ...request, requestId: 'csv-2' }).duplicates, 1);
  assert.equal(store.observations(dataset.id).length, 1);
  assert.throws(() => importCsv(store, { ...request, bytes: Buffer.from('different') }), /ID conflict/);
});

test('invalid batch rolls back earlier valid rows and retains failed original', t => {
  const { store } = setup(t);
  const result = importManual(store, input([observation, { ...observation, period: '2025-01-03', observedAt: '2025-01-03T00:00:00Z', values: { value: 'NaN' } }]));
  assert.equal(result.status, 'failed');
  assert.match(result.error, /Observation 2/);
  assert.equal(store.observations(dataset.id).length, 0);
  assert.ok(store.raw(result.rawHash).byteLength > 0);
});

test('corrections require expected revision and preserve original and as-of views', t => {
  const { store } = setup(t);
  importManual(store, input([observation]));
  const correction = { ...observation, publishedAt: '2025-01-03T16:00:00Z', values: { value: '1.026' } };
  const rejected = importManual(store, { ...input([correction]), requestId: 'reject' });
  assert.equal(rejected.status, 'failed');
  const accepted = importManual(store, { ...input([{ ...correction, expectedRevision: 1 }]), requestId: 'correct' });
  assert.equal(accepted.inserted, 1);
  assert.equal(store.observations(dataset.id).length, 2);
  assert.equal(store.series(dataset.id, '2025-01-02T20:00:00Z')[0].values.value, '1.025');
  assert.equal(store.series(dataset.id, '2025-01-03T20:00:00Z')[0].values.value, '1.026');
  const stale = importManual(store, { ...input([{ ...correction, values: { value: '1.027' }, expectedRevision: 1 }]), requestId: 'stale' });
  assert.equal(stale.status, 'failed');
});

test('CSV quoting, blank columns, UTF-8 and malformed input', () => {
  assert.deepEqual(parseCsv(Buffer.from('a,b\r\n"one, two","line\n""quote"""\r\n')), [{ a: 'one, two', b: 'line\n"quote"' }]);
  for (const content of ['a,a\n1,2', 'a,b\n1', 'a,b\n"unclosed,2', 'a,b\n"one"bad,2']) assert.throws(() => parseCsv(Buffer.from(content)));
  assert.throws(() => parseCsv(Buffer.from([0xff])));
});

test('CSV missing observation rejects numeric values rather than silently discarding them', t => {
  const { store } = setup(t);
  const receipt = importCsv(store, { requestId: 'bad-missing', datasetId: dataset.id, datasetRevision: 1,
    bytes: Buffer.from('period,observedAt,status,value\n2025-01-02,2025-01-02T00:00:00Z,missing,0') });
  assert.equal(receipt.status, 'failed');
  assert.equal(store.observations(dataset.id).length, 0);
});

const ecbCsv = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,UNIT_MULT\nEXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2025-01-02,1.025,A,0\n';
const ecbRequest = { requestId: 'ecb-1', datasetId: ecbUsdDataset.id, datasetRevision: 1, from: '2025-01-01T00:00:00Z', to: '2025-01-04T00:00:00Z' };

test('ECB decoding and completed receipt retry avoid another network request', async t => {
  const { store } = setup(t);
  store.saveDataset('ecb-create', ecbUsdDataset);
  let calls = 0;
  const fetcher = async url => {
    calls++;
    assert.match(url, /^https:\/\/data-api.ecb.europa.eu\/service\/data\/EXR\/D.USD.EUR.SP00.A/);
    return new Response(ecbCsv);
  };
  const receipt = await collectEcb(store, ecbRequest, fetcher);
  assert.equal(receipt.status, 'completed', receipt.error);
  assert.equal(receipt.inserted, 1);
  assert.equal(store.series(ecbUsdDataset.id)[0].publishedAt, null);
  assert.deepEqual(await collectEcb(store, ecbRequest, fetcher), receipt);
  assert.equal(calls, 1);
});

test('in-flight duplicate and dataset edit during fetch cannot overwrite state', async t => {
  const { store, path } = setup(t);
  store.saveDataset('ecb-create', ecbUsdDataset);
  const second = new ChartbookStore(path);
  let resolveResponse;
  const pending = collectEcb(store, ecbRequest, () => new Promise(resolve => { resolveResponse = resolve; }));
  try {
    const duplicate = await collectEcb(second, ecbRequest, () => { throw new Error('Must not fetch'); });
    assert.equal(duplicate.status, 'running');
    second.saveDataset('ecb-edit', { ...ecbUsdDataset, name: 'Edited', revision: 2 }, 1);
    resolveResponse(new Response(ecbCsv));
    const receipt = await pending;
    assert.equal(receipt.status, 'failed');
    assert.match(receipt.error, /changed during import/);
    assert.equal(store.observations(ecbUsdDataset.id).length, 0);
  } finally { second.close(); }
});

test('provider failures and wrong series retain prior successful observations', async t => {
  const { store } = setup(t);
  store.saveDataset('ecb-create', ecbUsdDataset);
  await collectEcb(store, ecbRequest, async () => new Response(ecbCsv));
  const unavailable = await collectEcb(store, { ...ecbRequest, requestId: 'http-fail' }, async () => new Response('Unavailable', { status: 503 }));
  assert.equal(unavailable.status, 'failed');
  const wrong = await collectEcb(store, { ...ecbRequest, requestId: 'wrong-series' }, async () => new Response(ecbCsv.replaceAll('USD', 'JPY')));
  assert.equal(wrong.status, 'failed');
  assert.ok(store.raw(wrong.rawHash).length > 0);
  assert.equal(store.series(ecbUsdDataset.id)[0].values.value, '1.025');
});
