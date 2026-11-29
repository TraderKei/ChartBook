import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, statSync, existsSync, copyFileSync, constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { canonical } from './contract.js';
import { hash } from './store.js';

const required = ['datasets','commands','raw_objects','imports','observations'];
const optional = ['chartbook_workspace','chartbook_commands'];
const LIMIT = 256 * 1024 * 1024;
function absent(path) {
  if ([path,path+'-wal',path+'-shm',path+'-journal'].some(existsSync)) throw new Error('대상 파일이 이미 있습니다. 새 경로를 지정해 주세요.');
}
function temporary(work) {
  const folder=mkdtempSync(join(tmpdir(),'chartbook-backup-'));
  try { return work(join(folder,'snapshot.sqlite')); }
  finally { rmSync(folder,{recursive:true,force:true}); }
}

/** Read-only inventory of a consistent SQLite snapshot, including original BLOBs. */
export function inspectDatabase(path) {
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    db.exec('PRAGMA trusted_schema=OFF;');
    const objects=db.prepare("SELECT type,name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND type!='index'").all();
    if(objects.some(o=>o.type!=='table' || ![...required,...optional].includes(o.name)) || required.some(name=>!objects.some(o=>o.name===name))) throw new Error('지원하지 않는 Chartbook DB 구조입니다.');
    const names=objects.map(o=>o.name);
    if(optional.some(n=>names.includes(n)) && !optional.every(n=>names.includes(n))) throw new Error('차트북 저장 테이블이 불완전합니다.');
    if(db.prepare('PRAGMA integrity_check').all().some(r=>r.integrity_check!=='ok') || db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('SQLite 무결성 검사 실패');
    const tables={};
    for(const name of [...names].sort()) {
      const rows=db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all();
      const normalized=rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,v instanceof Uint8Array?{base64:Buffer.from(v).toString('base64')}:v])));
      tables[name]={rows:rows.length,sha256:hash(canonical(normalized))};
      if(name==='raw_objects') for(const row of rows) if(hash(row.bytes)!==row.sha256) throw new Error('원본 바이트 해시 불일치');
      if(name!=='raw_objects') for(const row of rows) JSON.parse(row.payload);
    }
    for(const row of db.prepare('SELECT payload FROM imports').all()) {
      const receipt=JSON.parse(row.payload);
      if(receipt.rawHash && !db.prepare('SELECT 1 FROM raw_objects WHERE sha256=?').get(receipt.rawHash)) throw new Error('접수증 원본이 없습니다.');
    }
    const running=db.prepare('SELECT payload FROM imports').all().filter(r=>JSON.parse(r.payload).status==='running').length;
    return {tables,runningImports:running};
  } finally { db.close(); }
}

export function createBackup(source, destination) {
  source=resolve(source);destination=resolve(destination);
  if(!statSync(source).isFile()) throw new Error('원본 DB 파일이 필요합니다.');
  absent(destination);mkdirSync(dirname(destination),{recursive:true});
  return temporary(snapshot=>{
    const db=new DatabaseSync(source,{readOnly:true});
    try { db.exec('PRAGMA busy_timeout=5000;'); db.prepare('VACUUM INTO ?').run(snapshot); }
    finally { db.close(); }
    if(statSync(snapshot).size>LIMIT) throw new Error('현재 백업 한도는 DB 256 MiB입니다.');
    const inventory=inspectDatabase(snapshot), bytes=readFileSync(snapshot);
    const manifest={format:'chartbook-sqlite-backup',version:1,createdAt:new Date().toISOString(),byteLength:bytes.length,sha256:hash(bytes),...inventory};
    writeFileSync(destination,JSON.stringify({...manifest,database:bytes.toString('base64')}),{flag:'wx',mode:0o600});
    return manifest;
  });
}

function unpack(path, snapshot) {
  if(statSync(path).size>LIMIT*1.4+1048576) throw new Error('백업 파일 크기 한도 초과');
  const bundle=JSON.parse(readFileSync(path,'utf8'));
  if(bundle.format!=='chartbook-sqlite-backup' || bundle.version!==1 || typeof bundle.database!=='string') throw new Error('지원하지 않는 백업 형식입니다.');
  const bytes=Buffer.from(bundle.database,'base64');
  if(bytes.length>LIMIT || bytes.length!==bundle.byteLength || hash(bytes)!==bundle.sha256) throw new Error('백업 파일 해시 또는 크기 불일치');
  writeFileSync(snapshot,bytes,{flag:'wx',mode:0o600});
  const inventory=inspectDatabase(snapshot);
  if(canonical(inventory.tables)!==canonical(bundle.tables) || inventory.runningImports!==bundle.runningImports) throw new Error('백업 목록 대조 실패');
  return {format:bundle.format,version:bundle.version,createdAt:bundle.createdAt,byteLength:bytes.length,sha256:bundle.sha256,...inventory};
}
export function verifyBackup(path) { return temporary(snapshot=>unpack(resolve(path),snapshot)); }
export function restoreBackup(path, destination) {
  destination=resolve(destination);absent(destination);
  return temporary(snapshot=>{
    const manifest=unpack(resolve(path),snapshot);
    mkdirSync(dirname(destination),{recursive:true});absent(destination);
    copyFileSync(snapshot,destination,constants.COPYFILE_EXCL);
    return {...manifest,restored:true};
  });
}
