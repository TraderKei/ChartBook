import {integrateChartbook} from '../src/cloudflare/integration.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateKeyPair, SignJWT } from 'jose';
import { Miniflare } from 'miniflare';
import { D1DataRepository } from '../src/cloudflare/d1-data.js';
import { importD1, collectD1 } from '../src/cloudflare/d1-imports.js';
import { D1Repository } from '../src/cloudflare/d1-repository.js';
import { createHandler } from '../src/cloudflare/worker.js';
import { ecbUsdDataset } from '../src/data/adapters/ecb.js';

const config={CHARTBOOK_AUTH_MODE:'cloudflare-access',CHARTBOOK_OWNER_SUBJECT:'internal-owner',CHARTBOOK_ACCESS_SUBJECT:'access-user',CHARTBOOK_PUBLIC_ORIGIN:'https://chartbook.example',CHARTBOOK_ENVIRONMENT:'test',CHARTBOOK_ACCESS_TEAM_DOMAIN:'https://test.cloudflareaccess.com',CHARTBOOK_ACCESS_AUD:'test-audience'};
const keys=await generateKeyPair('RS256');
const token=async (claims={},key=keys.privateKey)=>new SignJWT({iss:config.CHARTBOOK_ACCESS_TEAM_DOMAIN,aud:config.CHARTBOOK_ACCESS_AUD,sub:config.CHARTBOOK_ACCESS_SUBJECT,exp:Math.floor(Date.now()/1000)+600,...claims}).setProtectedHeader({alg:'RS256'}).sign(key);
const handler=createHandler({verificationKey:keys.publicKey});
async function setup(t, beforeMigrations) {
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("test")}}',d1Databases:{CHARTBOOK_DB:'chartbook-test'}});
 t.after(()=>mf.dispose());const db=await mf.getD1Database('CHARTBOOK_DB');
 if(beforeMigrations)await beforeMigrations(db);
 for(const file of ['0001_chartbook_core.sql','0002_chartbook_observations.sql','0003_chartbook_transfer.sql']) for(const sql of readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8').split(';').filter(s=>s.trim()))await db.prepare(sql).run();
 return db;
}
test('Access verifies signed issuer/audience/subject/expiry before serving assets or DB',async()=>{
 const env={...config,ASSETS:{fetch:()=>new Response('private asset')}};
 const request=(jwt,extra={})=>new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/',{headers:{...(jwt?{'cf-access-jwt-assertion':jwt}:{}),...extra}});
 assert.equal((await handler(request(null,{'cf-access-authenticated-user-email':'owner@example.com','oai-authenticated-user-id':'internal-owner'}),env)).status,401);
 for(const claims of [{iss:'https://evil.example'},{aud:'wrong'},{exp:1}])assert.equal((await handler(request(await token(claims)),env)).status,401);
 assert.equal((await handler(request(await token({sub:'someone-else'})),env)).status,403);
 const wrong=await generateKeyPair('RS256');assert.equal((await handler(request(await token({},wrong.privateKey)),env)).status,401);
 const response=await handler(request(await token()),env);assert.equal(response.status,200);assert.equal(await response.text(),'private asset');assert.match(response.headers.get('cache-control'),/no-store/);
 assert.equal((await handler(request(await token()),{})).status,503);
 const root=new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/',{headers:{'cf-access-jwt-assertion':await token()}});
 const redirect=await handler(root,env);assert.equal(redirect.status,308);assert.equal(redirect.headers.get('location'),'/chartbook/');
 assert.equal((await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/'),env)).status,401);
 const legacy=Object.fromEntries(Object.entries(config).map(([k,v])=>[k.replace('CHARTBOOK_','PM_'),v]));
 assert.equal((await handler(root,legacy)).status,503);
 const shared=integrateChartbook({fetch:()=>new Response('host')},{fetch:handler});
 assert.equal(await (await shared.fetch(request(await token()),{...legacy,ASSETS:env.ASSETS})).text(),'private asset');
 assert.equal((await shared.fetch(request(null),{...legacy,ASSETS:env.ASSETS})).status,401);
});
test('D1 core persists drawings, isolates owners and atomically rejects concurrent revisions',async t=>{
 const db=await setup(t);const repo=new D1Repository(db,'owner-a');
 await repo.saveDataset('create',ecbUsdDataset);
 const chart={interval:'native',type:'line',scale:'linear',indicators:[],drawings:[{id:'line',version:1,kind:'line',axis:'price',interval:'native',scale:'linear',transform:ecbUsdDataset.transformVersion,adjustment:'raw',color:'#123456',width:2,extend:'none',points:[{key:'2026-01-01',value:1},{key:'2026-01-02',value:2}]}]};
 const categories=[{id:'fx',name:'FX',archived:false,items:[{id:'card',datasetId:ecbUsdDataset.id,range:'all',chart}]}];
 const request={commandId:'layout',expectedRevision:0,categories};const saved=await repo.saveWorkspace(request);
 assert.deepEqual(await repo.saveWorkspace(request),saved);
 assert.deepEqual(await new D1Repository(db,'owner-a').workspace(),saved);
 assert.deepEqual(await new D1Repository(db,'owner-b').workspace(),{revision:0,categories:[]});
 assert.deepEqual(await new D1Repository(db,'owner-b').datasets(),[]);
 const updates=await Promise.allSettled(['a','b'].map(commandId=>repo.saveWorkspace({commandId,expectedRevision:1,categories})));
 assert.equal(updates.filter(r=>r.status==='fulfilled').length,1);assert.equal(updates.filter(r=>r.status==='rejected')[0].reason.statusCode,409);
 assert.equal((await repo.workspace()).revision,2);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM cb_commands WHERE owner=?').bind('owner-a').first()).n,3);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM cb_guard').first()).n,0);
 await assert.rejects(()=>repo.saveWorkspace({...request,categories:[]}),e=>e.statusCode===409);
 const same={commandId:'same-concurrent',expectedRevision:2,categories};
 const repeated=await Promise.all([repo.saveWorkspace(same),repo.saveWorkspace(same)]);
 assert.deepEqual(repeated[0],repeated[1]);assert.equal((await repo.workspace()).revision,3);
 await assert.rejects(()=>repo.mutate('rollback',{kind:'test'},async()=>({result:{ok:true},statements:[
   db.prepare('INSERT INTO cb_workspace VALUES(?,?,?)').bind('temporary-owner',1,'{}'),
   db.prepare('INSERT INTO cb_guard VALUES(?,?)').bind('intentional-invalid',0),
 ]})));
 assert.equal(await db.prepare('SELECT * FROM cb_workspace WHERE owner=?').bind('temporary-owner').first(),null);
});
test('signed HTTP flow writes D1 only with same-origin JSON and routes private assets',async t=>{
 const db=await setup(t);const jwt=await token();
 const env={...config,CHARTBOOK_DB:db,ASSETS:{fetch:req=>new Response(new URL(req.url).pathname)}};
 const headers={'cf-access-jwt-assertion':jwt,'origin':config.CHARTBOOK_PUBLIC_ORIGIN,'content-type':'application/json','x-chartbook-token':'same-origin-json'};
 const post=(extra={})=>new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/api/dataset',{method:'POST',headers:{...headers,...extra},body:JSON.stringify({commandId:'http',dataset:ecbUsdDataset,expectedRevision:0})});
 assert.equal((await handler(post({origin:'https://evil.example'}),env)).status,403);
 assert.equal((await handler(post({'x-chartbook-token':'bad'}),env)).status,403);
 assert.equal((await handler(post(),env)).status,200);
 const state=await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/api/state',{headers}),env);
 assert.equal((await state.json()).datasets.length,1);
 const preview=await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/api/import/csv/preview',{method:'POST',headers,body:JSON.stringify({datasetId:ecbUsdDataset.id,datasetRevision:1,base64:Buffer.from('period,observedAt,value\n2025-01-02,2025-01-02T00:00:00Z,1.025\n').toString('base64')})}),env);
 assert.equal((await preview.json()).valid,true);
 assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM cb_imports').first()).count,0);
 assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM cb_raw_objects').first()).count,0);
 const manual=await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/api/import/manual',{method:'POST',headers,body:JSON.stringify({requestId:'http-manual',datasetId:ecbUsdDataset.id,datasetRevision:1,rows:[{period:'2025-01-02',observedAt:'2025-01-02T00:00:00Z',values:{value:'1.025'}}]})}),env);
 assert.equal((await manual.json()).status,'completed');
 const series=await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/api/series?id='+ecbUsdDataset.id+'&scope=detail',{headers}),env);
 assert.equal((await series.json()).observations[0].values.value,'1.025');
 const importedCsv=await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/api/import/csv',{method:'POST',headers,body:JSON.stringify({requestId:'http-csv',datasetId:ecbUsdDataset.id,datasetRevision:1,base64:Buffer.from('period,observedAt,value\n2025-01-03,2025-01-03T00:00:00Z,1.030\n').toString('base64')})}),env);
 assert.equal((await importedCsv.json()).status,'completed');
 assert.equal(await (await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/app.js',{headers}),env)).text(),'/app.js');
 assert.equal((await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/',{headers:{}}),env)).status,401);
 assert.equal((await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/api/state',{headers}),env)).status,404);
 await db.prepare('INSERT INTO cb_migrations VALUES(?,?,?)').bind(config.CHARTBOOK_OWNER_SUBJECT,'test-snapshot','copying').run();
 for(const status of ['copying','failed']) {
  await db.prepare('UPDATE cb_migrations SET status=? WHERE owner=?').bind(status,config.CHARTBOOK_OWNER_SUBJECT).run();
  assert.equal((await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/api/state',{headers}),env)).status,503);
 }
 await db.prepare("UPDATE cb_migrations SET status='verified' WHERE owner=?").bind(config.CHARTBOOK_OWNER_SUBJECT).run();
 assert.equal((await handler(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/api/state',{headers}),env)).status,200);
});

test('D1 imports preserve corrections, as-of views, failed originals and duplicates',async t=>{
 const db=await setup(t),repo=new D1DataRepository(db,'data-owner');await repo.saveDataset('seed',ecbUsdDataset);
 const row={period:'2025-01-02',observedAt:'2025-01-02T00:00:00Z',publishedAt:'2025-01-02T16:00:00Z',values:{value:'1.025'}};
 const request={requestId:'first',datasetId:ecbUsdDataset.id,datasetRevision:1,rows:[row]};
 const first=await importD1(repo,request,'manual');assert.equal(first.status,'completed');assert.equal(first.inserted,1);
 assert.deepEqual(await importD1(repo,request,'manual'),first);
 const duplicate=await importD1(repo,{...request,requestId:'duplicate'},'manual');assert.equal(duplicate.duplicates,1);
 const corrected=await importD1(repo,{...request,requestId:'correction',rows:[{...row,expectedRevision:1,publishedAt:'2025-01-03T16:00:00Z',values:{value:'1.030'}}]},'manual');assert.equal(corrected.status,'completed');
 assert.equal((await repo.series(ecbUsdDataset.id))[0].values.value,'1.030');
 assert.equal((await repo.series(ecbUsdDataset.id,'2025-01-03T00:00:00Z'))[0].values.value,'1.025');
 const failed=await importD1(repo,{...request,requestId:'bad-batch',rows:[{period:'2025-01-04',observedAt:'2025-01-04T00:00:00Z',values:{value:'1.1'}},{...row,values:{value:'bad'}}]},'manual');
 assert.equal(failed.status,'failed');assert.equal((await repo.observations(ecbUsdDataset.id)).length,2);
 assert.match(new TextDecoder().decode(await repo.raw(failed.rawHash)),/bad/);
 const other=new D1DataRepository(db,'other');assert.equal(await other.receipt('first'),null);await assert.rejects(()=>other.raw(first.rawHash));
 const csv=new TextEncoder().encode('period,observedAt,value\n2025-01-06,2025-01-06T00:00:00Z,1.045\n');
 const imported=await importD1(repo,{requestId:'csv',datasetId:ecbUsdDataset.id,datasetRevision:1,bytes:csv},'csv');assert.equal(imported.status,'completed');assert.deepEqual(await repo.raw(imported.rawHash),csv);
});
test('D1 provider retries, definition changes in flight and failed fetch preserve prior observations',async t=>{
 const db=await setup(t),repo=new D1DataRepository(db,'provider-owner');await repo.saveDataset('seed',ecbUsdDataset);
 const request={requestId:'provider',datasetId:ecbUsdDataset.id,datasetRevision:1,from:'2025-01-01T00:00:00Z',to:'2025-01-04T00:00:00Z'};
 const csv='KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE\nEXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2025-01-02,1.025\n';let calls=0;
 const fetcher=async()=>{calls++;return new Response(csv);};
 assert.equal((await collectD1(repo,request,fetcher)).status,'completed');
 assert.equal((await collectD1(repo,request,fetcher)).status,'completed');assert.equal(calls,1);
 const failed=await collectD1(repo,{...request,requestId:'network-fail'},async()=>{throw new Error('secret network details');});assert.equal(failed.status,'failed');assert.doesNotMatch(failed.error,/secret/);
 const changed=await collectD1(repo,{...request,requestId:'changed'},async()=>{await repo.saveDataset('disable',{...ecbUsdDataset,revision:2,active:false},1);return new Response(csv);});assert.equal(changed.status,'failed');assert.ok(changed.rawHash);
 assert.equal((await repo.series(ecbUsdDataset.id)).length,1);
});
test('D1 raw chunk reconstruction and concurrent identical imports are safe',async t=>{
 const db=await setup(t),repo=new D1DataRepository(db,'chunk-owner');await repo.saveDataset('seed',ecbUsdDataset);
 const bytes=new Uint8Array(1048576+23).fill(65);
 const raw=await repo.rawStatements(bytes);await db.batch(raw.statements);assert.deepEqual(await repo.raw(raw.hash),bytes);
 const request={requestId:'parallel',datasetId:ecbUsdDataset.id,datasetRevision:1,rows:[{period:'2025-01-02',observedAt:'2025-01-02T00:00:00Z',values:{value:'1.025'}}]};
 await Promise.all([importD1(repo,request,'manual'),importD1(repo,request,'manual')]);
 assert.equal((await repo.receipt('parallel')).status,'completed');assert.equal((await repo.observations(ecbUsdDataset.id)).length,1);
 const tooMany=await importD1(repo,{...request,requestId:'over-limit',rows:Array(1001).fill(request.rows[0])},'manual');assert.equal(tooMany.status,'failed');assert.match(tooMany.error,/1,000/);assert.ok(tooMany.rawHash);
});
test('D1 unknown storage errors remain pending and lost success responses recover terminal receipts',async t=>{
 const db=await setup(t),repo=new D1DataRepository(db,'uncertain-owner');await repo.saveDataset('seed',ecbUsdDataset);
 const request={requestId:'uncertain',datasetId:ecbUsdDataset.id,datasetRevision:1,rows:[{period:'2025-01-02',observedAt:'2025-01-02T00:00:00Z',values:{value:'1.025'}}]};
 const finish=repo.finish.bind(repo);repo.finish=async()=>{throw new Error('transport unavailable');};
 await assert.rejects(()=>importD1(repo,request,'manual'),/transport/);assert.equal((await repo.receipt('uncertain')).status,'running');assert.equal((await repo.observations(ecbUsdDataset.id)).length,0);
 repo.finish=async(...args)=>{await finish(...args);throw new Error('response lost');};
 const done=await importD1(repo,{...request,requestId:'lost-response'},'manual');assert.equal(done.status,'completed');assert.equal((await repo.observations(ecbUsdDataset.id)).length,1);
});

test('shared D1 migrations and signed Chartbook writes preserve existing host rows',async t=>{
 const db=await setup(t,async db=>{
  await db.prepare('CREATE TABLE host_records (id TEXT PRIMARY KEY, payload TEXT NOT NULL)').run();
  await db.prepare('INSERT INTO host_records VALUES (?,?)').bind('keep','existing host data').run();
 });
 const before=await db.prepare('SELECT * FROM host_records ORDER BY id').all();
 // Reapplying the Chartbook-only schema must not disturb the shared database.
 for(const file of ['0001_chartbook_core.sql','0002_chartbook_observations.sql','0003_chartbook_transfer.sql'])for(const sql of readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8').split(';').filter(s=>s.trim()))await db.prepare(sql).run();
 const hostVars=Object.fromEntries(Object.entries(config).map(([k,v])=>[k.replace('CHARTBOOK_','PM_'),v]));
 const env={...hostVars,DB:db,CHARTBOOK_DB:{prepare(){throw new Error('Wrong database');}},CHARTBOOK_OWNER_SUBJECT:'wrong-owner'};
 const combined=integrateChartbook({fetch:async(_req,env)=>Response.json(await env.DB.prepare('SELECT * FROM host_records ORDER BY id').all())},{fetch:handler});
 const headers={'cf-access-jwt-assertion':await token(),origin:config.CHARTBOOK_PUBLIC_ORIGIN,'content-type':'application/json','x-chartbook-token':'same-origin-json'};
 const request=new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/chartbook/api/dataset',{method:'POST',headers,body:JSON.stringify({commandId:'shared-create',dataset:ecbUsdDataset,expectedRevision:0})});
 assert.equal((await combined.fetch(request,env)).status,200);
 assert.equal((await db.prepare('SELECT owner FROM cb_datasets').first()).owner,config.CHARTBOOK_OWNER_SUBJECT);
 const hostResponse=await combined.fetch(new Request(config.CHARTBOOK_PUBLIC_ORIGIN+'/api/host'),env);
 assert.deepEqual((await hostResponse.json()).results,before.results);
 assert.deepEqual((await db.prepare('SELECT * FROM host_records ORDER BY id').all()).results,before.results);
});
