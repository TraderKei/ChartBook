import { DatabaseSync } from 'node:sqlite';
import { canonical } from '../data/contract.js';
import { hash } from '../data/store.js';
import { inspectDatabase } from '../data/backup.js';
import { D1DataRepository } from '../cloudflare/d1-data.js';

const mappings={datasets:'cb_datasets',imports:'cb_imports',observations:'cb_observations',chartbook_workspace:'cb_workspace'};
const summary=rows=>({rows:rows.length,sha256:hash(canonical(rows.map(r=>canonical(r)).sort()))});
export function readSnapshot(path) {
  inspectDatabase(path);
  const source=new DatabaseSync(path,{readOnly:true});
  try {
    const names=source.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name);
    return Object.fromEntries(['datasets','commands','raw_objects','imports','observations','chartbook_workspace','chartbook_commands'].map(name=>[name,names.includes(name)?source.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all():[]]));
  } finally {source.close();}
}

/** Operates only on the caller's isolated D1. Never updates or deletes an existing owner. */
export async function transferSnapshot(db,owner,tables,snapshotHash,{batchSize=100}={}) {
  if(typeof owner!=='string'||!owner||owner.length>256)throw new Error('Invalid owner');
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>500)throw new Error('Invalid batch size');
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  const targets=['cb_revision','cb_commands','cb_datasets','cb_workspace','cb_raw_objects','cb_raw_chunks','cb_imports','cb_observations','cb_legacy_commands','cb_migrations'];
  // Single atomic claim. A prior partial import is also rejected, never overwritten.
  const guard=crypto.randomUUID();
  const count=targets.map(t=>`(SELECT COUNT(*) FROM ${t} WHERE owner=?)`).join('+');
  await db.batch([
    q(`INSERT INTO cb_guard(id,ok) SELECT ?,CASE WHEN ${count}=0 THEN 1 ELSE 0 END`,guard,...targets.map(()=>owner)),
    q('INSERT INTO cb_migrations VALUES(?,?,?)',owner,snapshotHash,'copying'),
    q('DELETE FROM cb_guard WHERE id=?',guard),
  ]);
  try {
    const repo=new D1DataRepository(db,owner);
    let pending=[];
    const flush=async()=>{if(pending.length){await db.batch(pending);pending=[];}};
    const enqueue=async statement=>{pending.push(statement);if(pending.length>=batchSize)await flush();};
    for(const row of tables.datasets)await enqueue(q('INSERT INTO cb_datasets VALUES(?,?,?,?)',owner,row.id,row.revision,row.payload));
    await flush();
    for(const row of tables.raw_objects) {
      if(hash(row.bytes)!==row.sha256)throw new Error('Source raw hash mismatch');
      const raw=await repo.rawStatements(row.bytes);
      // Keep a raw object's manifest and its chunks in the same transaction.
      await db.batch(raw.statements);
    }
    for(const row of tables.imports)await enqueue(q('INSERT INTO cb_imports VALUES(?,?,?,?)',owner,row.id,row.fingerprint,row.payload));
    for(const row of tables.observations)await enqueue(q('INSERT INTO cb_observations VALUES(?,?,?,?,?,?,?,?,?)',owner,row.id,row.dataset_id,row.dataset_revision,row.period,row.observed_at,row.revision,row.raw_hash,row.payload));
    for(const row of tables.chartbook_workspace)await enqueue(q('INSERT INTO cb_workspace VALUES(?,?,?)',owner,row.revision,row.payload));
    for(const [kind,name] of [['dataset','commands'],['workspace','chartbook_commands']])for(const row of tables[name])await enqueue(q('INSERT INTO cb_legacy_commands VALUES(?,?,?,?,?)',owner,kind,row.id,row.fingerprint,row.payload));
    await enqueue(q('INSERT INTO cb_revision VALUES(?,?)',owner,1));await flush();
    const evidence=await compareSnapshot(db,owner,tables);
    await q("UPDATE cb_migrations SET status='verified' WHERE owner=? AND snapshot_hash=?",owner,snapshotHash).run();
    return {snapshotHash,...evidence};
  } catch(error) {
    await q("UPDATE cb_migrations SET status='failed' WHERE owner=?",owner).run();
    throw error;
  }
}

export async function compareSnapshot(db,owner,tables) {
  const repo=new D1DataRepository(db,owner),comparison={};
  for(const [source,target] of Object.entries(mappings)) {
    const {results}=await db.prepare(`SELECT * FROM ${target} WHERE owner=?`).bind(owner).all();
    const rows=results.map(({owner:ignored,...row})=>source==='chartbook_workspace'?{id:1,...row}:row);
    const expected=summary(tables[source]),actual=summary(rows);
    if(canonical(expected)!==canonical(actual))throw new Error(`Transfer mismatch: ${source}`);
    comparison[source]=actual;
  }
  for(const [kind,name] of [['dataset','commands'],['workspace','chartbook_commands']]) {
    const {results}=await db.prepare('SELECT id,fingerprint,payload FROM cb_legacy_commands WHERE owner=? AND kind=?').bind(owner,kind).all();
    if(canonical(summary(results))!==canonical(summary(tables[name])))throw new Error(`Transfer mismatch: ${name}`);
    comparison[name]=summary(results);
  }
  const {results:raws}=await db.prepare('SELECT sha256,byte_length FROM cb_raw_objects WHERE owner=? ORDER BY sha256').bind(owner).all();
  const expectedRaw=tables.raw_objects.map(row=>({sha256:row.sha256,byte_length:row.bytes.length}));
  if(canonical(summary(raws))!==canonical(summary(expectedRaw)))throw new Error('Raw inventory mismatch');
  for(const row of tables.raw_objects) {
    const bytes=await repo.raw(row.sha256);
    if(!Buffer.from(bytes).equals(Buffer.from(row.bytes)))throw new Error('Raw bytes mismatch');
  }
  comparison.raw_objects=summary(raws);
  const workspace=tables.chartbook_workspace[0]?JSON.parse(tables.chartbook_workspace[0].payload):{categories:[]};
  const cards=workspace.categories.flatMap(c=>c.items);
  return {verified:true,tables:comparison,categories:workspace.categories.length,cards:cards.length,
    indicators:cards.reduce((n,c)=>n+(c.chart?.indicators?.length||0),0),drawings:cards.reduce((n,c)=>n+(c.chart?.drawings?.length||0),0),
    runningImports:tables.imports.filter(r=>JSON.parse(r.payload).status==='running').length};
}
