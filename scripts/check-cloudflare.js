import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {integrationPlan} from '../src/operations/dev-preflight.js';
const baselinePath=resolve(process.argv[2]||'../PositionManagement/dist-cloudflare/server/wrangler.json');
const report={checkedAt:new Date().toISOString(),mode:'shared-worker',baselinePresent:existsSync(baselinePath),offline:'blocked',remoteAccount:'not_checked',accessPolicy:'not_checked',deployment:'not_attempted'};
try {
 if(!report.baselinePresent)throw Object.assign(new Error(),{code:'BASELINE_FILE_MISSING'});
 const plan=integrationPlan(JSON.parse(readFileSync(baselinePath,'utf8')));
 report.offline='consistent';report.databaseBinding=plan.databaseBinding;report.preservedCronCount=plan.baseline.triggers?.crons?.length||0;report.preservedWorkflowCount=plan.baseline.workflows?.length||0;
 report.next='Prepare combined build, verify active remote baseline and back up shared D1 before applying cb_ migrations';
} catch(error){report.blocker=error.code||'INVALID_BASELINE';process.exitCode=1;}
mkdirSync('.chartbook/deployment',{recursive:true});writeFileSync('.chartbook/deployment/preflight.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
