import { canonical, instant } from './contract.js';
import { hash } from './store.js';
import { csvObservations, MAX_BYTES } from './csv.js';
import { ecbAdapter } from './adapters/ecb.js';
import { cdsAdapter } from './adapters/irates-cds.js';

function complete(store, requestId, bytes, decode) {
  try {
    const receivedAt = new Date().toISOString();
    const rows = decode().map(row => ({ ...row,
      observedAt: new Date(instant(row.observedAt)).toISOString(),
      publishedAt: row.publishedAt == null ? null : new Date(instant(row.publishedAt)).toISOString(),
    }));
    return store.commitImport(requestId, bytes, rows, receivedAt);
  } catch (error) {
    // Store the rejected source too. No observations survive a failed batch.
    return store.failImport(requestId, error.message, bytes);
  }
}

/** A repeated file under a new request is also deduplicated by observation content. */
export function importCsv(store, { requestId, datasetId, datasetRevision, bytes }) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_BYTES) throw new Error('Invalid CSV size');
  const request = { requestId, datasetId, datasetRevision, mode: 'csv', contentHash: hash(bytes) };
  const start = store.beginImport(request);
  if (!start.fresh) return start.receipt;
  return complete(store, requestId, bytes, () => csvObservations(bytes, store.dataset(datasetId)));
}

export function importManual(store, { requestId, datasetId, datasetRevision, rows }) {
  if (!Array.isArray(rows)) throw new Error('Manual input must be an observation array');
  const bytes = Buffer.from(canonical(rows));
  if (bytes.byteLength > MAX_BYTES) throw new Error('Manual input exceeds 8 MiB');
  const request = { requestId, datasetId, datasetRevision, mode: 'manual', contentHash: hash(bytes) };
  const start = store.beginImport(request);
  if (!start.fresh) return start.receipt;
  return complete(store, requestId, bytes, () => rows);
}

/** @param {import('./contract.js').DataAdapter} adapter */
export async function collectProvider(store, { requestId, datasetId, datasetRevision, from, to }, adapter, fetcher) {
  const dataset = store.dataset(datasetId);
  if (!dataset) throw new Error('Dataset not found');
  const url = adapter.sourceUrl(dataset, from, to);
  const start = store.beginImport({ requestId, datasetId, datasetRevision, mode: adapter.id, from, to, url });
  if (!start.fresh) return start.receipt;
  let bytes;
  try {
    bytes = await adapter.fetchRaw(url, fetcher);
  } catch (error) {
    const message = /^(?:ECB |CDS |Unsupported)/.test(error.message) ? error.message : 'Provider request failed or timed out';
    return store.failImport(requestId, message);
  }
  return complete(store, requestId, bytes, () => adapter.decode(bytes, from, to));
}

export function collectEcb(store, request, fetcher) {
  return collectProvider(store, request, ecbAdapter, fetcher);
}

export function collectCds(store, request, fetcher) {
  return collectProvider(store, request, cdsAdapter, fetcher);
}
