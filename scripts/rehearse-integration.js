import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {Miniflare} from 'miniflare';
const baselinePath=resolve(process.argv[2]||'../PositionManagement/dist-cloudflare/server/wrangler.json');
const baseline=JSON.parse(readFileSync(baselinePath,'utf8'));
const existingMain=resolve(dirname(baselinePath),baseline.main);
const output=resolve('.chartbook/integration-rehearsals/'+Date.now());mkdirSync(output,{recursive:true});
const spec=target=>JSON.stringify(relative(output,resolve(target)).replaceAll('\\','/'));
const source=['import existing from '+spec(existingMain)+';','export * from '+spec(existingMain)+';','import chartbook from '+spec('src/cloudflare/worker.js')+';','import {integrateChartbook} from '+spec('src/cloudflare/integration.js')+';','export default integrateChartbook(existing,chartbook);'].join('\n');
const entry=resolve(output,'entry.js');writeFileSync(entry,source);
const {build}=await import(pathToFileURL(resolve(process.argv[3]||'../PositionManagement/node_modules/esbuild/lib/main.js')));
const bundled=await build({entryPoints:[entry],outfile:resolve(output,'worker.js'),bundle:true,format:'esm',platform:'neutral',target:'es2022',conditions:['workerd','worker','browser'],external:['cloudflare:*','node:*'],metafile:true,logLevel:'silent'});
const exports=Object.values(bundled.metafile.outputs).flatMap(item=>item.exports);
if(!exports.includes('default')||!exports.includes('PositionManagementWorkflow'))throw new Error('Missing host exports');
const vars={PM_AUTH_MODE:'cloudflare-access',PM_ENVIRONMENT:'development',PM_OWNER_SUBJECT:'local-rehearsal-owner',PM_ACCESS_SUBJECT:'local-rehearsal-subject',PM_ACCESS_TEAM_DOMAIN:'https://local-test.cloudflareaccess.com',PM_ACCESS_AUD:'local-test-audience',PM_PUBLIC_ORIGIN:'https://local-test.example'};
let mf;const checks=[];
try {
 mf=new Miniflare({modules:[{type:'ESModule',path:resolve(output,'worker.js')}],compatibilityDate:baseline.compatibility_date,compatibilityFlags:baseline.compatibility_flags||[],bindings:vars,d1Databases:{DB:'local-shared-rehearsal'},r2Buckets:['BUCKET']});
 for(const path of ['/','/chartbook/','/chartbook/api/state']) {
  const response=await mf.dispatchFetch('https://local-test.example'+path);
  if(![401,403].includes(response.status))throw new Error('Unexpected anonymous status '+response.status+' for '+path);
  checks.push({path,status:response.status});
 }
 const evidence={checkedAt:new Date().toISOString(),kind:'local-only-real-host-bundle',hostMainSha256:createHash('sha256').update(readFileSync(existingMain)).digest('hex'),exports,checks,remoteModified:false,authenticatedFlows:'covered by signed handler tests; not exercised in this real host runtime'};
 writeFileSync(resolve(output,'evidence.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify({output,...evidence},null,2));
} finally {await mf?.dispose();}
