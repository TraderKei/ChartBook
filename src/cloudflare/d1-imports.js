import { canonical, instant } from '../data/contract.js';
import { csvObservations, MAX_BYTES } from '../data/csv.js';
import { ecbAdapter } from '../data/adapters/ecb.js';
import { cdsAdapter } from '../data/adapters/irates-cds.js';
import { bytesHash, ImportInputError } from './d1-data.js';
async function complete(store,id,bytes,decode) {
  let rows;
  try { rows=decode().map(row=>({...row,observedAt:new Date(instant(row.observedAt)).toISOString(),publishedAt:row.publishedAt==null?null:new Date(instant(row.publishedAt)).toISOString()})); }
  catch(error) { return store.finish(id,bytes,null,error.message); }
  try { return await store.finish(id,bytes,rows,null); }
  catch(error) {
    const receipt=await store.receipt(id);
    if(receipt && receipt.status!=='running')return receipt;
    if(error instanceof ImportInputError)return store.finish(id,bytes,null,error.message);
    // Unknown storage/transport failures remain running; never invent failure after an uncertain commit.
    throw error;
  }
}
export async function importD1(store,input,mode) {
  let bytes;
  if(mode==='manual') {if(!Array.isArray(input.rows))throw new Error('Manual rows required');bytes=new TextEncoder().encode(canonical(input.rows));}
  else bytes=input.bytes;
  if(!(bytes instanceof Uint8Array)||bytes.byteLength>MAX_BYTES)throw new Error('8 MiB 이하 원본을 입력해 주세요.');
  const request={requestId:input.requestId,datasetId:input.datasetId,datasetRevision:input.datasetRevision,mode,contentHash:await bytesHash(bytes)};
  const start=await store.beginImport(request);if(!start.fresh)return start.receipt;
  const dataset=await store.dataset(input.datasetId);
  return complete(store,input.requestId,bytes,()=>mode==='manual'?input.rows:csvObservations(bytes,dataset));
}
export async function collectD1(store,input,fetcher) {
  const dataset=await store.dataset(input.datasetId);if(!dataset)throw new Error('Dataset not found');
  const adapter=dataset.sourceId==='IRATES_DTCC'?cdsAdapter:ecbAdapter;
  const url=adapter.sourceUrl(dataset,input.from,input.to);
  const request={requestId:input.requestId,datasetId:input.datasetId,datasetRevision:input.datasetRevision,mode:adapter.id,from:input.from,to:input.to,url};
  const start=await store.beginImport(request);if(!start.fresh)return start.receipt;
  let bytes;
  try {bytes=await adapter.fetchRaw(url,fetcher);}
  catch(error) {return store.finish(input.requestId,null,null,/^(?:ECB |CDS |Unsupported)/.test(error.message)?error.message:'Provider request failed or timed out');}
  return complete(store,input.requestId,bytes,()=>adapter.decode(bytes,input.from,input.to));
}
