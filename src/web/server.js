import { previewCsv } from '../data/csv-preview.js';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { ChartbookStore } from '../data/store.js';
import { WorkspaceRepository } from '../data/workspace.js';
import { importCsv, importManual, collectEcb, collectCds } from '../data/imports.js';
import { ecbUsdDataset } from '../data/adapters/ecb.js';
import { cdsDatasets } from '../data/adapters/irates-cds.js';

const files = new Map([
  ['/overview.js', ['overview.js', 'text/javascript; charset=utf-8']],
  ['/observation-table.js', ['observation-table.js', 'text/javascript; charset=utf-8']],
  ['/refresh-runner.js', ['refresh-runner.js', 'text/javascript; charset=utf-8']],
  ['/drawings.js', ['../../chart/drawings.js', 'text/javascript; charset=utf-8']],
  ['/drawing-tools.js', ['drawing-tools.js', 'text/javascript; charset=utf-8']],
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/chart-view.js', ['chart-view.js', 'text/javascript; charset=utf-8']],
  ['/chart-detail.js', ['chart-detail.js', 'text/javascript; charset=utf-8']],
  ['/chart-engine.js', ['../../chart/engine.js', 'text/javascript; charset=utf-8']],
]);

async function body(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('JSON 요청이 필요합니다.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 12 * 1024 * 1024) throw new Error('요청 파일이 너무 큽니다.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

/** Local preview server. C6 will supply the deployment authentication boundary. */
export function createChartbookServer(store) {
  const workspace = new WorkspaceRepository(store);
  const csrfToken = randomBytes(32).toString('hex');
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const port = request.socket.localPort;
      const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!allowedHosts.includes(request.headers.host) || request.headers['sec-fetch-site'] === 'cross-site') {
        json(response, 403, { error: '허용되지 않은 접근입니다.' }); return;
      }
      const origin = `http://${request.headers.host}`;
      if (request.headers.origin && request.headers.origin !== origin) {
        json(response, 403, { error: '다른 사이트의 요청은 허용되지 않습니다.' }); return;
      }
      const url = new URL(request.url, origin);
      if (url.pathname === '/chartbook') { response.writeHead(308, { Location: '/chartbook/' }); response.end(); return; }
      if (url.pathname.startsWith('/chartbook/')) url.pathname = url.pathname.slice('/chartbook'.length);
      if (request.method === 'GET' && files.has(url.pathname)) {
        const [file, contentType] = files.get(url.pathname);
        response.setHeader('Content-Type', contentType);
        response.end(await readFile(new URL(`./public/${file}`, import.meta.url))); return;
      }
      if (request.method === 'GET' && url.pathname === '/api/state') {
        json(response, 200, { workspace: workspace.read(), datasets: store.datasets(), receipts: store.receipts().slice(0, 200), csrfToken }); return;
      }
      if (request.method === 'GET' && url.pathname === '/api/series') {
        const dataset = store.dataset(url.searchParams.get('id'));
        if (!dataset) { json(response, 404, { error: '데이터셋을 찾을 수 없습니다.' }); return; }
        const series = store.series(dataset.id);
        const detail = url.searchParams.get('scope') === 'detail';
        json(response, 200, { dataset, total: series.length, observations: detail ? series : series.slice(-400) }); return;
      }
      if (request.method !== 'POST' || !url.pathname.startsWith('/api/')) {
        json(response, 404, { error: '요청 경로를 찾을 수 없습니다.' }); return;
      }
      if (request.headers['x-chartbook-token'] !== csrfToken) {
        json(response, 403, { error: '페이지를 새로고침한 뒤 다시 시도해 주세요.' }); return;
      }
      const input = await body(request);
      let result;
      switch (url.pathname) {
        case '/api/workspace': result = workspace.save(input); break;
        case '/api/dataset': result = store.saveDataset(input.commandId, input.dataset, input.expectedRevision); break;
        case '/api/ecb/register': result = store.saveDataset(input.commandId, ecbUsdDataset); break;
        case '/api/cds/register': {
          const definition = cdsDatasets.find(item => item.providerCode === input.name);
          if (!definition) throw new Error('지원하지 않는 CDS 기업입니다.');
          result = store.saveDataset(input.commandId, definition); break;
        }
        case '/api/import/manual': result = importManual(store, input); break;
        case '/api/import/csv/preview':
        case '/api/import/csv': {
          if (typeof input.base64 !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.base64)) throw new Error('잘못된 파일 형식입니다.');
          const bytes = Buffer.from(input.base64, 'base64');
          result = url.pathname.endsWith('/preview') ? previewCsv(store.dataset(input.datasetId), input.datasetRevision, bytes) : importCsv(store, { ...input, bytes }); break;
        }
        case '/api/refresh': result = await (store.dataset(input.datasetId)?.sourceId === 'IRATES_DTCC' ? collectCds(store, input) : collectEcb(store, input)); break;
        default: json(response, 404, { error: '요청 경로를 찾을 수 없습니다.' }); return;
      }
      json(response, 200, result);
    } catch (error) {
      json(response, error.statusCode ?? 400, { error: error.message });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const store = new ChartbookStore(resolve(process.env.CHARTBOOK_DB || '.chartbook/chartbook.sqlite'));
  const server = createChartbookServer(store);
  const port = Number(process.env.PORT || 4173);
  server.listen(port, '127.0.0.1', () => console.log(`Chartbook: http://127.0.0.1:${server.address().port}`));
  const stop = () => server.close(() => { store.close(); process.exit(0); });
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
