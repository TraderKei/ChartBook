import { canonical, validateObservation, seriesAsOf } from '../data/contract.js';
import { D1Repository } from './d1-repository.js';
import { MAX_BYTES } from '../data/csv.js';
export const D1_MAX_ROWS=1000;
export class ImportInputError extends Error {}
export async function bytesHash(bytes) {return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');}
const encode=value=>new TextEncoder().encode(canonical(value));
const fingerprint=value=>bytesHash(encode(value));
const semantic=row=>canonical({period:row.period,observedAt:row.observedAt,publishedAt:row.publishedAt,status:row.status,values:row.values});
const validId=value=>{if(typeof value!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(value))throw new Error('Invalid request ID');};
export class D1DataRepository extends D1Repository {
  async receipt(id) {const row=await this.query('SELECT payload FROM cb_imports WHERE owner=? AND id=?',this.owner,id).first();return row?JSON.parse(row.payload):null;}
  async receipts() {const {results}=await this.query('SELECT payload FROM cb_imports WHERE owner=? ORDER BY rowid DESC LIMIT 200',this.owner).all();return results.map(r=>JSON.parse(r.payload));}
  async observations(datasetId) {const {results}=await this.query('SELECT payload FROM cb_observations WHERE owner=? AND dataset_id=? ORDER BY observed_at,revision',this.owner,datasetId).all();return results.map(r=>JSON.parse(r.payload));}
  async series(datasetId,cutoff=new Date().toISOString()) {return seriesAsOf(await this.observations(datasetId),datasetId,cutoff);}
  async beginImport(request) {
    validId(request.requestId);const fp=await fingerprint(request),collector=crypto.randomUUID();
    const readExisting=async()=>{const row=await this.query('SELECT fingerprint,payload FROM cb_imports WHERE owner=? AND id=?',this.owner,request.requestId).first();if(!row)return null;if(row.fingerprint!==fp)throw new Error('Import ID conflict');return JSON.parse(row.payload);};
    const prior=await readExisting();if(prior)return {fresh:false,receipt:prior};
    try {
      const receipt=await this.mutate('ib_'+await fingerprint(request.requestId),request,async()=>{
        const prior=await readExisting();if(prior)return {result:prior,statements:[]};
        const dataset=await this.dataset(request.datasetId);
        if(!dataset?.active||dataset.revision!==request.datasetRevision)throw new Error('Dataset revision conflict or inactive');
        const receipt={...request,collector,status:'running',startedAt:new Date().toISOString(),inserted:0,duplicates:0,rawHash:null};
        return {result:receipt,statements:[this.query('INSERT INTO cb_imports VALUES(?,?,?,?)',this.owner,request.requestId,fp,canonical(receipt))]};
      });
      return {fresh:receipt.collector===collector,receipt};
    } catch(error) {const receipt=await readExisting();if(receipt)return {fresh:false,receipt};throw error;}
  }
  async rawStatements(bytes) {
    if(!(bytes instanceof Uint8Array)||bytes.byteLength>MAX_BYTES)throw new Error('Raw object exceeds 8 MiB');
    const hash=await bytesHash(bytes);
    const statements=[this.query('INSERT INTO cb_raw_objects VALUES(?,?,?) ON CONFLICT DO NOTHING',this.owner,hash,bytes.byteLength)];
    for(let offset=0,index=0;offset<bytes.byteLength;offset+=1048576,index++) statements.push(this.query('INSERT INTO cb_raw_chunks VALUES(?,?,?,?) ON CONFLICT DO NOTHING',this.owner,hash,index,bytes.slice(offset,offset+1048576).buffer));
    return {hash,statements};
  }
  async raw(hash) {
    const meta=await this.query('SELECT byte_length FROM cb_raw_objects WHERE owner=? AND sha256=?',this.owner,hash).first();if(!meta)throw new Error('Raw object missing');
    const {results}=await this.query('SELECT chunk_index,bytes FROM cb_raw_chunks WHERE owner=? AND sha256=? ORDER BY chunk_index',this.owner,hash).all();
    const bytes=new Uint8Array(meta.byte_length);let offset=0;
    for(const [i,row] of results.entries()){if(i!==row.chunk_index)throw new Error('Raw chunk missing');const chunk=new Uint8Array(row.bytes);bytes.set(chunk,offset);offset+=chunk.length;}
    if(offset!==bytes.length||await bytesHash(bytes)!==hash)throw new Error('Raw hash mismatch');return bytes;
  }
  async finish(requestId,bytes,rows,errorMessage,receivedAt=new Date().toISOString()) {
    const raw=bytes?await this.rawStatements(bytes):null;
    const command='if_'+await fingerprint(requestId);
    // One finalization command per receipt. A lost response cannot downgrade a completed import.
    const terminal=await this.receipt(requestId);if(terminal && terminal.status!=='running')return terminal;
    return this.mutate(command,{requestId,rawHash:raw?.hash||null,rows,errorMessage},async()=>{
      const receipt=await this.receipt(requestId);if(!receipt)throw new Error('Import missing');
      if(receipt.status!=='running')return {result:receipt,statements:[]};
      const statements=raw?[...raw.statements]:[];let inserted=0,duplicates=0;
      if(!errorMessage) {
        const dataset=await this.dataset(receipt.datasetId);
        if(!dataset?.active||dataset.revision!==receipt.datasetRevision)throw new ImportInputError('Dataset changed during import');
        if(!Array.isArray(rows)||rows.length>D1_MAX_ROWS)throw new ImportInputError('D1 입력은 한 번에 1,000개 관측까지 지원합니다.');
        const previous=new Map((await this.observations(dataset.id)).map(row=>[row.period+'/'+row.observedAt,row]));
        for(const [index,row] of rows.entries()) {
          const key=row.period+'/'+row.observedAt,prior=previous.get(key);
          let observation;
          try { observation=validateObservation(dataset,{id:await fingerprint(requestId+'/'+index),datasetId:dataset.id,datasetRevision:dataset.revision,sourceId:dataset.sourceId,rawReference:raw.hash,receivedAt,revision:(prior?.revision||0)+1,period:row.period,observedAt:row.observedAt,publishedAt:row.publishedAt??null,status:row.status??'observed',values:row.values}); } catch(error) { throw new ImportInputError(error.message); }
          if(prior&&semantic(prior)===semantic(observation)){duplicates++;continue;}
          if((row.expectedRevision??0)!==(prior?.revision||0))throw new ImportInputError('Observation revision conflict; provide expectedRevision');
          statements.push(this.query('INSERT INTO cb_observations VALUES(?,?,?,?,?,?,?,?,?)',this.owner,observation.id,dataset.id,dataset.revision,observation.period,observation.observedAt,observation.revision,raw.hash,canonical(observation)));
          previous.set(key,observation);inserted++;
        }
      }
      const result={...receipt,status:errorMessage?'failed':'completed',rawHash:raw?.hash||null,inserted,duplicates,finishedAt:receivedAt,...(errorMessage?{error:errorMessage}:{})};
      statements.push(this.query('UPDATE cb_imports SET payload=? WHERE owner=? AND id=?',canonical(result),this.owner,requestId));
      return {result,statements};
    });
  }
}
