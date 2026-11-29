import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { ChartbookStore } from '../src/data/store.js';
import { WorkspaceRepository } from '../src/data/workspace.js';
import { importManual } from '../src/data/imports.js';
import { ecbUsdDataset } from '../src/data/adapters/ecb.js';
import { readSnapshot,transferSnapshot,compareSnapshot } from '../src/operations/d1-transfer.js';
import { D1DataRepository } from '../src/cloudflare/d1-data.js';
import { importD1 } from '../src/cloudflare/d1-imports.js';
async function setup(t) {
 const folder=mkdtempSync(join(tmpdir(),'chartbook-transfer-'));
 const store=new ChartbookStore(join(folder,'source.sqlite'));const workspace=new WorkspaceRepository(store);
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("test")}}',d1Databases:{CHARTBOOK_DB:'test'}});
 t.after(async()=>{store.close();await mf.dispose();rmSync(folder,{recursive:true,force:true});});
 const db=await mf.getD1Database('CHARTBOOK_DB');
 for(const file of ['0001_chartbook_core.sql','0002_chartbook_observations.sql','0003_chartbook_transfer.sql'])for(const sql of readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8').split(';').filter(s=>s.trim()))await db.prepare(sql).run();
 store.saveDataset('seed',ecbUsdDataset);
 const request={requestId:'manual',datasetId:ecbUsdDataset.id,datasetRevision:1,rows:[{period:'2025-01-02',observedAt:'2025-01-02T00:00:00Z',values:{value:'1.025'}}]};
 importManual(store,request);importManual(store,{...request,requestId:'correction',rows:[{...request.rows[0],expectedRevision:1,values:{value:'1.030'}}]});
 const layout={commandId:'layout',expectedRevision:0,categories:[{id:'fx',name:'FX',archived:false,items:[{id:'card',datasetId:ecbUsdDataset.id,range:'all',chart:{interval:'native',type:'line',scale:'linear',indicators:[],drawings:[{id:'line',version:1,kind:'line',axis:'price',interval:'native',scale:'linear',transform:ecbUsdDataset.transformVersion,adjustment:'raw',color:'#123456',width:2,extend:'none',points:[{key:'2025-01-02',value:1},{key:'2025-01-03',value:2}]}]}}]}]};
 workspace.save(layout);
 return {db,store,request,layout,tables:readSnapshot(join(folder,'source.sqlite'))};
}
test('SQLite-to-D1 preserves every record and supports old retries plus new revisions',async t=>{
 const {db,store,request,layout,tables}=await setup(t);
 const result=await transferSnapshot(db,'owner',tables,'snapshot');assert.equal(result.verified,true);assert.equal(result.drawings,1);
 const repo=new D1DataRepository(db,'owner');
 assert.deepEqual(await repo.observations(ecbUsdDataset.id),store.observations(ecbUsdDataset.id));
 assert.deepEqual(await importD1(repo,request,'manual'),store.receipt('manual'));
 assert.deepEqual(await repo.saveDataset('seed',ecbUsdDataset),store.dataset(ecbUsdDataset.id));
 assert.deepEqual(await repo.saveWorkspace(layout),new WorkspaceRepository(store).read());
 await assert.rejects(()=>repo.saveDataset('seed',{...ecbUsdDataset,name:'changed'}));
 await repo.saveDataset('new-revision',{...ecbUsdDataset,revision:2,name:'new'},1);assert.equal((await repo.dataset(ecbUsdDataset.id)).revision,2);
 assert.equal((await repo.saveWorkspace({...layout,commandId:'new-layout',expectedRevision:1})).revision,2);
});
test('transfer refuses occupied owners and retains failed staging without exposing verified state',async t=>{
 const {db,tables}=await setup(t);
 await transferSnapshot(db,'existing',tables,'snapshot');
 await assert.rejects(()=>transferSnapshot(db,'existing',tables,'snapshot'));
 await compareSnapshot(db,'existing',tables);
 const broken=structuredClone(tables);broken.observations[0].raw_hash='missing';
 await assert.rejects(()=>transferSnapshot(db,'failed',broken,'snapshot',{batchSize:1}));
 assert.equal((await db.prepare('SELECT status FROM cb_migrations WHERE owner=?').bind('failed').first()).status,'failed');
 await assert.rejects(()=>transferSnapshot(db,'failed',tables,'snapshot'));
 await compareSnapshot(db,'existing',tables);
});
test('verification detects payload drift and raw chunk corruption',async t=>{
 const {db,tables}=await setup(t);await transferSnapshot(db,'owner',tables,'snapshot');
 await db.prepare("UPDATE cb_imports SET payload='{}' WHERE owner=?").bind('owner').run();
 await assert.rejects(()=>compareSnapshot(db,'owner',tables),/mismatch/);
 await transferSnapshot(db,'raw-owner',tables,'snapshot');
 await db.prepare('UPDATE cb_raw_chunks SET bytes=? WHERE owner=?').bind(new Uint8Array([1,2]).buffer,'raw-owner').run();
 await assert.rejects(()=>compareSnapshot(db,'raw-owner',tables),/hash|mismatch/i);
});
