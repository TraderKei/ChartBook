import {readSecurityConfig} from '../cloudflare/security-policy.js';
import {sharedEnvironment} from '../cloudflare/integration.js';
const fail=code=>{throw Object.assign(new Error(code),{code});};
/** Validate the existing configured DEV build without creating a second identity. */
export function checkSharedBaseline(baseline) {
 if(!baseline || !/^[a-f0-9]{32}$/.test(baseline.account_id||'') || /^0+$/.test(baseline.account_id))fail('CONFIGURED_BASELINE_REQUIRED');
 if(!baseline.name?.endsWith('-dev') || baseline.vars?.PM_ENVIRONMENT!=='development')fail('DEV_BASELINE_REQUIRED');
 if(baseline.vars?.PM_AUTH_MODE!=='cloudflare-access')fail('ACCESS_REQUIRED');
 const security=readSecurityConfig(sharedEnvironment(baseline.vars));
 if(!security.publicOrigin.startsWith('https://'))fail('HTTPS_REQUIRED');
 if(baseline.preview_urls!==false || baseline.assets?.run_worker_first!==true || baseline.assets?.binding!=='ASSETS')fail('AUTHENTICATED_ASSETS_REQUIRED');
 const db=baseline.d1_databases?.find(item=>item.binding==='DB');
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(db?.database_id||'') || /^0+-0+-0+-0+-0+$/.test(db.database_id) || db.database_id==='00000000-0000-4000-8000-000000000000')fail('DATABASE_REQUIRED');
 if(!baseline.main || !baseline.assets.directory)fail('BUILD_PATHS_REQUIRED');
 return {security,db};
}
export function integrationPlan(baseline) {
 checkSharedBaseline(baseline);
 return {baseline:structuredClone(baseline),route:'/chartbook/',databaseBinding:'DB',tablePrefix:'cb_',migrations:['0001_chartbook_core.sql','0002_chartbook_observations.sql','0003_chartbook_transfer.sql']};
}
