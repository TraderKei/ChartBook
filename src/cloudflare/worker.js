import { previewCsv } from '../data/csv-preview.js';
import { readSecurityConfig, SecurityError, assertMutationPolicy, readBoundedJsonBody } from './security-policy.js';
import { authenticateAccessOwner } from './access-auth.js';
import { D1DataRepository } from './d1-data.js';
import { importD1, collectD1 } from './d1-imports.js';
import { ecbUsdDataset } from '../data/adapters/ecb.js';
import { cdsDatasets } from '../data/adapters/irates-cds.js';

const headers = { 'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" };
const json=(value,status=200)=>Response.json(value,{status,headers});
/** Test key injection is programmatic only; never derived from request/env bindings. */
export function createHandler(verificationOptions) {
  return async function handle(request,env) {
    try {
      const config=readSecurityConfig(env);
      if(config.authMode!=='cloudflare-access')throw new SecurityError(503,'SECURITY_NOT_CONFIGURED','Access 설정이 필요합니다.');
      const url=new URL(request.url);
      if(url.origin!==config.publicOrigin)throw new SecurityError(403,'ORIGIN','허용되지 않은 주소입니다.');
      const owner=await authenticateAccessOwner(request.headers,config,verificationOptions);
      if(request.headers.get('sec-fetch-site')==='cross-site' || (request.headers.has('origin') && request.headers.get('origin')!==config.publicOrigin)) throw new SecurityError(403,'ORIGIN','다른 사이트의 요청은 허용되지 않습니다.');
      if(url.pathname==='/' || url.pathname==='/chartbook')return new Response(null,{status:308,headers:{...headers,Location:'/chartbook/'}});
      if(!url.pathname.startsWith('/chartbook/'))return json({error:'경로를 찾을 수 없습니다.'},404);
      const path=url.pathname.slice('/chartbook'.length);
      if(!path.startsWith('/api/')) {
        if(!['GET','HEAD'].includes(request.method))return json({error:'허용하지 않는 메서드입니다.'},405);
        if(!['/','/overview.js','/observation-table.js','/refresh-runner.js','/app.js','/style.css','/chart-view.js','/chart-detail.js','/chart-engine.js','/drawings.js','/drawing-tools.js'].includes(path))return json({error:'파일을 찾을 수 없습니다.'},404);
        const response=await env.ASSETS.fetch(new Request(new URL(path==='/'?'/index.html':path,url.origin),{method:request.method}));
        const secured=new Headers(response.headers);for(const [key,value] of Object.entries(headers))secured.set(key,value);
        return new Response(response.body,{status:response.status,headers:secured});
      }
      const migration=await env.CHARTBOOK_DB.prepare('SELECT status FROM cb_migrations WHERE owner=?').bind(owner.userId).first();
      if(migration && migration.status!=='verified')throw new SecurityError(503,'MIGRATION_PENDING','데이터 이전 검증이 완료되지 않았습니다.');
      const repo=new D1DataRepository(env.CHARTBOOK_DB,owner.userId);
      if(request.method==='GET' && path==='/api/state')return json({workspace:await repo.workspace(),datasets:await repo.datasets(),receipts:await repo.receipts(),csrfToken:'same-origin-json',notice:'D1 저장소 · 입력당 최대 1,000개 관측 / 원본 8 MiB'});
      if(request.method==='GET' && path==='/api/series') {
        const dataset=await repo.dataset(url.searchParams.get('id'));if(!dataset)return json({error:'데이터셋을 찾을 수 없습니다.'},404);
        const series=await repo.series(dataset.id);return json({dataset,total:series.length,observations:url.searchParams.get('scope')==='detail'?series:series.slice(-400)});
      }
      if(request.method!=='POST')return json({error:'경로를 찾을 수 없습니다.'},404);
      assertMutationPolicy(request,config);
      if(request.headers.get('x-chartbook-token')!=='same-origin-json')throw new SecurityError(403,'CSRF','화면에서 다시 요청해 주세요.');
      const input=await readBoundedJsonBody(request,12*1024*1024);
      if(path==='/api/workspace')return json(await repo.saveWorkspace(input));
      if(path==='/api/dataset')return json(await repo.saveDataset(input.commandId,input.dataset,input.expectedRevision));
      if(path==='/api/ecb/register')return json(await repo.saveDataset(input.commandId,ecbUsdDataset));
      if(path==='/api/cds/register') {
        const definition=cdsDatasets.find(item=>item.providerCode===input.name);
        if(!definition)throw new Error('Unsupported CDS issuer');
        return json(await repo.saveDataset(input.commandId,definition));
      }
      if(path==='/api/import/manual')return json(await importD1(repo,input,'manual'));
      if(path==='/api/import/csv' || path==='/api/import/csv/preview') {
        if(typeof input.base64!=='string'||input.base64.length>12*1024*1024||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.base64))throw new Error('Invalid base64');
        const bytes=Uint8Array.from(atob(input.base64),c=>c.charCodeAt(0));if(path.endsWith('/preview'))return json(previewCsv(await repo.dataset(input.datasetId),input.datasetRevision,bytes,1000));
        return json(await importD1(repo,{...input,bytes},'csv'));
      }
      if(path==='/api/refresh')return json(await collectD1(repo,input));
      return json({error:'경로를 찾을 수 없습니다.'},404);
    } catch(error) {
      if(error instanceof SecurityError)return json({error:error.message,code:error.code},error.status);
      if(error.statusCode===409)return json({error:error.message},409);
      // Never expose D1 SQL, bindings, tokens or upstream exception strings.
      return json({error:'요청을 처리하지 못했습니다. 입력과 연결 상태를 확인해 주세요.'},400);
    }
  };
}
export default {fetch:createHandler()};
