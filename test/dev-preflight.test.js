import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {pathToFileURL} from 'node:url';
import {checkSharedBaseline,integrationPlan} from '../src/operations/dev-preflight.js';
import {prepareIntegration} from '../src/operations/prepare-integration.js';
import {integrateChartbook} from '../src/cloudflare/integration.js';
const baseline={name:'position-management-dev',account_id:'a'.repeat(32),main:'index.js',preview_urls:false,assets:{binding:'ASSETS',run_worker_first:true,directory:'client'},d1_databases:[{binding:'DB',database_id:'12345678-1234-1234-1234-123456789abc',database_name:'existing-dev'}],vars:{PM_AUTH_MODE:'cloudflare-access',PM_ENVIRONMENT:'development',PM_OWNER_SUBJECT:'existing-owner',PM_ACCESS_SUBJECT:'existing-sub',PM_ACCESS_TEAM_DOMAIN:'https://example.cloudflareaccess.com',PM_ACCESS_AUD:'audience',PM_PUBLIC_ORIGIN:'https://position-management-dev.account.workers.dev'},triggers:{crons:['0 23 * * *']},workflows:[{name:'workflow-dev',class_name:'PositionManagementWorkflow'}],services:[{binding:'MARKET',service:'market-dev'}],r2_buckets:[{binding:'BUCKET',bucket_name:'existing-dev'}]};
test('shared configuration preserves all existing bindings, schedules and owner mapping',()=>{
 const before=structuredClone(baseline),plan=integrationPlan(baseline);
 assert.deepEqual(baseline,before);assert.deepEqual(plan.baseline,baseline);assert.equal(plan.databaseBinding,'DB');
 assert.equal(checkSharedBaseline(baseline).security.ownerSubject,'existing-owner');
 for(const edit of [s=>s.account_id='',s=>s.vars.PM_OWNER_SUBJECT='',s=>s.vars.PM_ENVIRONMENT='production',s=>s.preview_urls=true,s=>s.assets.run_worker_first=false,s=>s.d1_databases[0].database_id='00000000-0000-4000-8000-000000000000']){const s=structuredClone(baseline);edit(s);assert.throws(()=>checkSharedBaseline(s));}
});
test('shared routing preserves host paths/events and maps host identity and DB only for Chartbook',async()=>{
 let mapped,path;const scheduled=()=>42,queue=()=>43;
 const existing={scheduled,queue,fetch:(_req,env)=>new Response(env.DB==='shared'?'host':'wrong')};
 const chartbook={fetch:(_request,env)=>{mapped=env;return env.ASSETS.fetch(new Request('https://example.test/app.js'));}};
 const combined=integrateChartbook(existing,chartbook);
 const env={...baseline.vars,DB:'shared',CHARTBOOK_DB:'wrong',CHARTBOOK_OWNER_SUBJECT:'wrong',ASSETS:{fetch:req=>{path=new URL(req.url).pathname;return new Response('asset');}}};
 for(const route of ['/','/api/ledger','/chartbook-other'])assert.equal(await combined.fetch(new Request('https://example.test'+route),env).text(),'host');
 assert.equal(await (await combined.fetch(new Request('https://example.test/chartbook/'),env)).text(),'asset');
 assert.equal(mapped.CHARTBOOK_DB,env.DB);assert.equal(mapped.CHARTBOOK_OWNER_SUBJECT,baseline.vars.PM_OWNER_SUBJECT);assert.equal(mapped.CHARTBOOK_ACCESS_SUBJECT,baseline.vars.PM_ACCESS_SUBJECT);
 assert.equal(path,'/chartbook/app.js');assert.equal(combined.scheduled,scheduled);assert.equal(combined.queue,queue);assert.equal(env.CHARTBOOK_DB,'wrong');
});
test('combined entry preserves named exports and merges assets without overwriting host build',async t=>{
 const root=mkdtempSync(join(tmpdir(),'chartbook-integration-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 writeFileSync(join(root,'package.json'),'{"type":"module"}');
 mkdirSync(join(root,'client'));writeFileSync(join(root,'client','host.js'),'host asset');
 writeFileSync(join(root,'index.js'),'export class PositionManagementWorkflow {} ; export default {scheduled(){return 42},fetch(){return new Response("host")}};');
 writeFileSync(join(root,'wrangler.json'),JSON.stringify(baseline));
 mkdirSync(join(root,'.chartbook/cloudflare-assets'),{recursive:true});writeFileSync(join(root,'.chartbook/cloudflare-assets/index.html'),'chartbook asset');
 mkdirSync(join(root,'src/cloudflare'),{recursive:true});
 writeFileSync(join(root,'src/cloudflare/worker.js'),'export default {fetch(){return new Response("chartbook")}}');
 writeFileSync(join(root,'src/cloudflare/integration.js'),readFileSync(new URL('../src/cloudflare/integration.js',import.meta.url)));
 const outputPath=join(root,'prepared'),args={baselinePath:join(root,'wrangler.json'),outputPath,chartbookRoot:root};
 const result=prepareIntegration(args),entry=await import(pathToFileURL(result.entry));
 assert.equal(entry.PositionManagementWorkflow.name,'PositionManagementWorkflow');assert.equal(entry.default.scheduled(),42);
 assert.equal(await entry.default.fetch(new Request('https://example.test/'),{}).text(),'host');
 assert.equal(readFileSync(join(outputPath,'assets/chartbook/index.html'),'utf8'),'chartbook asset');assert.equal(readFileSync(join(outputPath,'assets/host.js'),'utf8'),'host asset');
 assert.deepEqual(JSON.parse(readFileSync(join(root,'wrangler.json'),'utf8')),baseline);
 assert.throws(()=>prepareIntegration(args),/already exists/);
 mkdirSync(join(root,'client/chartbook'));assert.throws(()=>prepareIntegration({...args,outputPath:join(root,'other')}),/conflict/);
});
