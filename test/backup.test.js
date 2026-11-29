import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChartbookStore } from '../src/data/store.js';
import { WorkspaceRepository } from '../src/data/workspace.js';
import { importManual } from '../src/data/imports.js';
import { ecbUsdDataset } from '../src/data/adapters/ecb.js';
import { createBackup, verifyBackup, restoreBackup, inspectDatabase } from '../src/data/backup.js';
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'chartbook-recovery-test-'));
  const source=join(dir,'live.sqlite'),bundle=join(dir,'backup.json'),target=join(dir,'restored.sqlite');
  const store=new ChartbookStore(source);new WorkspaceRepository(store);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  store.saveDataset('create',ecbUsdDataset);
  const request={requestId:'import',datasetId:ecbUsdDataset.id,datasetRevision:1,rows:[{period:'2025-01-02',observedAt:'2025-01-02T00:00:00Z',values:{value:'1.025'}}]};
  importManual(store,request);
  importManual(store,{...request,requestId:'correction',rows:[{...request.rows[0],expectedRevision:1,values:{value:'1.030'}}]});
  store.saveDataset('rename',{...ecbUsdDataset,revision:2,name:'Renamed'},1);
  const drawing={id:'line',version:1,kind:'line',axis:'price',interval:'native',scale:'linear',transform:ecbUsdDataset.transformVersion,adjustment:'raw',color:'#123456',width:2,extend:'right',points:[{key:'2025-01-02T00:00:00Z',value:1.02},{key:'2025-01-03T00:00:00Z',value:1.04}]};
  new WorkspaceRepository(store).save({commandId:'layout',expectedRevision:0,categories:[{id:'fx',name:'FX',archived:false,items:[{id:'card',datasetId:ecbUsdDataset.id,range:'all',chart:{interval:'native',type:'line',scale:'linear',indicators:[],drawings:[drawing]}}]}]});
  return {store,source,bundle,target,request,dir};
}
test('live WAL snapshot restores all versions, original bytes, workspace drawings and retry receipts',t=>{
  const {store,source,bundle,target,request}=setup(t);
  const manifest=createBackup(source,bundle);
  assert.equal(manifest.tables.observations.rows,2);
  assert.deepEqual(verifyBackup(bundle),manifest);
  // A write after the snapshot must not leak into the restored database.
  store.saveDataset('after-backup',{...store.dataset(ecbUsdDataset.id),revision:3,name:'Later'},2);
  restoreBackup(bundle,target);
  assert.deepEqual(inspectDatabase(target).tables,manifest.tables);
  const restored=new ChartbookStore(target);
  try {
    assert.equal(restored.dataset(ecbUsdDataset.id).revision,2);
    assert.equal(restored.datasetHistory(ecbUsdDataset.id).length,2);
    assert.equal(restored.observations(ecbUsdDataset.id).length,2);
    assert.equal(restored.series(ecbUsdDataset.id)[0].values.value,'1.030');
    assert.deepEqual(new WorkspaceRepository(restored).read(),new WorkspaceRepository(store).read());
    for(const receipt of restored.receipts()) assert.deepEqual(restored.raw(receipt.rawHash),store.raw(receipt.rawHash));
    assert.deepEqual(importManual(restored,request),store.receipt('import'));
  } finally {restored.close();}
});
test('tampered bytes or inventory fail before destination creation',t=>{
  const {source,bundle,target,dir}=setup(t);createBackup(source,bundle);
  const original=JSON.parse(readFileSync(bundle));
  for(const change of [b=>{b.sha256='0'.repeat(64);},b=>{b.tables.observations.rows++;},b=>{b.version=2;}]) {
    const bad=structuredClone(original);change(bad);const path=join(dir,'bad.json');writeFileSync(path,JSON.stringify(bad));
    assert.throws(()=>restoreBackup(path,target));assert.equal(existsSync(target),false);
  }
});
test('backup and restore never overwrite existing files or SQLite sidecars',t=>{
  const {source,bundle,target}=setup(t);createBackup(source,bundle);
  const bytes=readFileSync(bundle);
  assert.throws(()=>createBackup(source,bundle));assert.deepEqual(readFileSync(bundle),bytes);
  assert.throws(()=>restoreBackup(bundle,source));
  writeFileSync(target+'-wal','occupied');assert.throws(()=>restoreBackup(bundle,target));assert.equal(existsSync(target),false);
});
test('raw-byte corruption is rejected and running imports remain explicit',t=>{
  const {store,source,bundle}=setup(t);
  store.beginImport({requestId:'pending',datasetId:ecbUsdDataset.id,datasetRevision:2,mode:'manual'});
  assert.equal(createBackup(source,bundle).runningImports,1);
  store.db.prepare('UPDATE raw_objects SET bytes=?').run(Buffer.from('corrupt'));
  assert.throws(()=>createBackup(source,bundle+'.corrupt'),/해시/);
  assert.equal(existsSync(bundle+'.corrupt'),false);
});
