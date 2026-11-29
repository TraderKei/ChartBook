import { Miniflare } from 'miniflare';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { resolve,join,dirname } from 'node:path';
import { restoreBackup } from '../src/data/backup.js';
import { readSnapshot,transferSnapshot,compareSnapshot } from '../src/operations/d1-transfer.js';

const [backup,destination,...extra]=process.argv.slice(2);
let runtime;
try {
 if(!backup||!destination||extra.length)throw new Error('사용법: npm run rehearse:d1 -- 백업.json 새로운결과폴더');
 const directory=resolve(destination);mkdirSync(dirname(directory),{recursive:true});mkdirSync(directory);
 const manifest=restoreBackup(resolve(backup),join(directory,'source.sqlite'));
 const tables=readSnapshot(join(directory,'source.sqlite'));
 const options={modules:true,script:'export default {fetch(){return new Response("local rehearsal only",{status:403})}}',d1Databases:{CHARTBOOK_DB:'chartbook-rehearsal'},d1Persist:join(directory,'d1')};
 runtime=new Miniflare(options);const db=await runtime.getD1Database('CHARTBOOK_DB');
 for(const file of ['0001_chartbook_core.sql','0002_chartbook_observations.sql','0003_chartbook_transfer.sql']) {
  for(const sql of readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8').split(';').filter(s=>s.trim()))await db.prepare(sql).run();
 }
 const result=await transferSnapshot(db,'rehearsal-owner',tables,manifest.sha256);
 await runtime.dispose();runtime=new Miniflare(options);
 await compareSnapshot(await runtime.getD1Database('CHARTBOOK_DB'),'rehearsal-owner',tables);
 const evidence={...result,verifiedAt:new Date().toISOString(),target:'local-miniflare-d1',reopenedAndCompared:true,remoteModified:false};
 writeFileSync(join(directory,'evidence.json'),JSON.stringify(evidence,null,2),{flag:'wx'});
 console.log(JSON.stringify(evidence,null,2));
} catch(error) {console.error(error.message);process.exitCode=1;}
finally {await runtime?.dispose();}
