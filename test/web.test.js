import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get } from 'node:http';
import { ChartbookStore } from '../src/data/store.js';
import { WorkspaceRepository } from '../src/data/workspace.js';
import { createChartbookServer } from '../src/web/server.js';
import { ecbUsdDataset } from '../src/data/adapters/ecb.js';

function setup(t) {
  const store = new ChartbookStore(':memory:');
  store.saveDataset('create', ecbUsdDataset);
  t.after(() => store.close());
  return { store, workspace: new WorkspaceRepository(store) };
}
const item = id => ({ id, datasetId: ecbUsdDataset.id, range: 'all' });

test('removing a card preserves other category placement and source dataset', t => {
  const { store, workspace } = setup(t);
  const first = workspace.save({ commandId: 'first', expectedRevision: 0, categories: [
    { id: 'a', name: '매크로', archived: false, items: [item('card-a')] },
    { id: 'b', name: '환율', archived: false, items: [item('card-b')] },
  ] });
  first.categories[0].items = [];
  const saved = workspace.save({ commandId: 'remove', expectedRevision: 1, categories: first.categories });
  assert.equal(saved.categories[1].items.length, 1);
  assert.equal(store.dataset(ecbUsdDataset.id).revision, 1);
  const next = new WorkspaceRepository(store);
  assert.deepEqual(next.read(), saved);
});

test('workspace edits are idempotent, revision checked and references validated', t => {
  const { workspace } = setup(t);
  const request = { commandId: 'first', expectedRevision: 0, categories: [{ id: 'a', name: 'FX', archived: false, items: [item('one'), item('two')] }] };
  workspace.save(request);
  assert.deepEqual(workspace.save(request), workspace.read());
  assert.throws(() => workspace.save({ ...request, commandId: 'stale' }), /변경/);
  const categories = structuredClone(request.categories);
  categories[0].archived = true;
  categories[0].items.reverse();
  workspace.save({ commandId: 'reorder', expectedRevision: 1, categories });
  assert.equal(workspace.read().categories[0].items[0].id, 'two');
  assert.equal(workspace.read().categories[0].archived, true);
  categories[0].items[0].datasetId = 'nonexistent';
  assert.throws(() => workspace.save({ commandId: 'bad', expectedRevision: 2, categories }), /데이터셋/);
  assert.equal(workspace.read().revision, 2);
});

test('HTTP flow serves UI, saves workspace, imports observations and rejects cross-origin writes', async t => {
  const { store } = setup(t);
  const server = createChartbookServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Chartbook/);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal((await fetch(base + '/chartbook/')).status, 200);
    assert.match(await (await fetch(base + '/chartbook/app.js')).text(), /import.meta.url/);
    assert.equal((await fetch(base + '/chartbook/api/state')).status, 200);
    const initial = await (await fetch(`${base}/api/state`)).json();
    const headers = { 'Content-Type': 'application/json', 'X-Chartbook-Token': initial.csrfToken, Origin: base };
    const request = { commandId: 'web-save', expectedRevision: 0, categories: [{ id: 'fx', name: '환율', archived: false, items: [item('web-card')] }] };
    const saved = await fetch(`${base}/api/workspace`, { method: 'POST', headers, body: JSON.stringify(request) });
    assert.equal(saved.status, 200);
    const denied = await fetch(`${base}/api/workspace`, { method: 'POST', headers: { ...headers, Origin: 'https://example.com' }, body: JSON.stringify(request) });
    assert.equal(denied.status, 403);
    const tokenDenied = await fetch(`${base}/api/workspace`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
    assert.equal(tokenDenied.status, 403);
    const hostStatus = await new Promise((resolve, reject) => {
      get(`${base}/api/state`, { headers: { Host: 'untrusted.example' } }, response => {
        response.resume(); resolve(response.statusCode);
      }).on('error', reject);
    });
    assert.equal(hostStatus, 403);
    const stale = await fetch(`${base}/api/workspace`, { method: 'POST', headers, body: JSON.stringify({ ...request, commandId: 'stale' }) });
    assert.equal(stale.status, 409);
    const beforePreview = store.receipts().length;
    const previewInput = { datasetId: ecbUsdDataset.id, datasetRevision: 1, base64: Buffer.from('period,observedAt,value\n2025-01-01,2025-01-01T00:00:00Z,1.1\n').toString('base64') };
    const preview = await fetch(base + '/chartbook/api/import/csv/preview', {method:'POST',headers,body:JSON.stringify(previewInput)});
    assert.equal(preview.status,200);assert.equal((await preview.json()).valid,true);
    assert.equal(store.receipts().length,beforePreview);
    assert.equal((await fetch(base + '/api/import/csv/preview', {method:'POST',headers:{...headers,'X-Chartbook-Token':'wrong'},body:JSON.stringify(previewInput)})).status,403);
    const imported = await fetch(`${base}/api/import/manual`, { method: 'POST', headers, body: JSON.stringify({
      requestId: 'manual-web', datasetId: ecbUsdDataset.id, datasetRevision: 1,
      rows: [{ period: '2025-01-01', observedAt: '2025-01-01T00:00:00Z', values: { value: '1.1' } }],
    }) });
    assert.equal((await imported.json()).status, 'completed');
    const series = await (await fetch(`${base}/api/series?id=${ecbUsdDataset.id}`)).json();
    assert.equal(series.observations[0].values.value, '1.1');
    for (const path of ['/overview.js', '/chartbook/overview.js', '/observation-table.js', '/chartbook/observation-table.js', '/refresh-runner.js', '/chartbook/refresh-runner.js', '/chart-engine.js', '/chart-view.js', '/chart-detail.js', '/drawings.js', '/drawing-tools.js']) {
      const module = await fetch(base + path);
      assert.equal(module.status, 200);
      assert.match(module.headers.get('content-type'), /javascript/);
    }
    const many = Array.from({ length: 405 }, (_, i) => {
      const date = new Date(Date.UTC(2023, 0, i + 1));
      return { period: date.toISOString().slice(0,10), observedAt: date.toISOString(), values: { value: '1.2' } };
    });
    const history = await fetch(`${base}/api/import/manual`, { method: 'POST', headers, body: JSON.stringify({ requestId: 'long-history', datasetId: ecbUsdDataset.id, datasetRevision: 1, rows: many }) });
    assert.equal((await history.json()).status, 'completed');
    assert.equal((await (await fetch(`${base}/api/series?id=${ecbUsdDataset.id}`)).json()).observations.length, 400);
    assert.equal((await (await fetch(`${base}/api/series?id=${ecbUsdDataset.id}&scope=detail`)).json()).observations.length, 406);
    assert.equal((await fetch(`${base}/src/data/store.js`)).status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
