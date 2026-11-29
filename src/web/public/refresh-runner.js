/** Sequential collection: deduplicate cards, isolate failures, keep original receipts. */
export async function refreshDatasets(ids, collect, onProgress = () => {}) {
  const unique = [...new Set(ids)];
  const results = [];
  for (const id of unique) {
    onProgress({ id, completed: results.length, total: unique.length });
    try {
      const receipt = await collect(id);
      results.push({ id, status: receipt.status === 'completed' ? 'completed' : 'failed', receipt });
    } catch (error) {
      results.push({ id, status: 'failed', error: error.message || '연결 오류' });
    }
  }
  return results;
}

/** Unknown outcomes reuse the exact request; a terminal failed receipt needs a new ID. */
export function retryCollectionRequest(result, dataset, newId) {
  if (result.status === 'completed') return null;
  if (!dataset?.active || dataset.method !== 'api' || !['ECB', 'IRATES_DTCC'].includes(dataset.sourceId)) return null;
  if (!result.request || dataset.revision !== result.request.datasetRevision) return null;
  const request = structuredClone(result.request);
  if (result.receipt?.status === 'failed') request.requestId = newId();
  return request;
}

/** Filters only the loaded receipt window; never implies a full database search. */
export function receiptPage(receipts, datasets, { datasetId = '', status = '', query = '', page = 1 } = {}) {
  const names = new Map(datasets.map(item => [item.id, item.name]));
  const needle = query.trim().toLocaleLowerCase();
  const matches = receipts.filter(item => (!datasetId || item.datasetId === datasetId) &&
    (!status || item.status === status) &&
    [names.get(item.datasetId), item.datasetId, item.requestId, item.error, item.mode].join(' ').toLocaleLowerCase().includes(needle));
  const pages = Math.max(1, Math.ceil(matches.length / 25));
  const current = Math.min(pages, Math.max(1, Number.isInteger(page) ? page : 1));
  return { items: matches.slice((current - 1) * 25, current * 25), total: matches.length, page: current, pages };
}

/** Retry exactly the same URL and body so request IDs remain idempotent. */
export async function requestJson(path, data, { baseUrl, csrfToken, fetcher = fetch }) {
  const url = new URL(path.replace(/^\//, ''), new URL('./', baseUrl));
  const options = data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Chartbook-Token': csrfToken },
    body: JSON.stringify(data),
  };
  let response;
  try { response = await fetcher(url, options); }
  catch {
    try { response = await fetcher(url, options); }
    catch (cause) { throw new Error('서버에 연결하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.', { cause }); }
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '요청을 처리하지 못했습니다.');
  return result;
}

/** Share in-flight reads, but never retain a rejected promise after connection recovery. */
export function cachedRead(cache, key, read) {
  if (!cache.has(key)) {
    const pending = Promise.resolve().then(read).catch(error => {
      if (cache.get(key) === pending) cache.delete(key);
      throw error;
    });
    cache.set(key, pending);
  }
  return cache.get(key);
}
