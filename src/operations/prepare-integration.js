import {readFileSync,existsSync,mkdirSync,cpSync,writeFileSync} from 'node:fs';
import {resolve,dirname,relative} from 'node:path';
import {integrationPlan} from './dev-preflight.js';
const specifier=(from,to)=>{const path=relative(from,to).replaceAll('\\','/');return path.startsWith('.')?path:'./'+path;};
/** Prepare reviewable local inputs only; no deploy config or remote writes. */
export function prepareIntegration({baselinePath,outputPath,chartbookRoot=process.cwd()}) {
 baselinePath=resolve(baselinePath);outputPath=resolve(outputPath);chartbookRoot=resolve(chartbookRoot);
 const baseline=JSON.parse(readFileSync(baselinePath,'utf8')),plan=integrationPlan(baseline);
 const existingMain=resolve(dirname(baselinePath),baseline.main);
 const existingAssets=resolve(dirname(baselinePath),baseline.assets.directory);
 const chartAssets=resolve(chartbookRoot,'.chartbook/cloudflare-assets');
 for(const path of [existingMain,existingAssets,chartAssets])if(!existsSync(path))throw new Error('Build input missing');
 if(existsSync(outputPath))throw new Error('Output already exists; choose a new directory');
 if(existsSync(resolve(existingAssets,'chartbook')))throw new Error('Existing /chartbook assets conflict');
 mkdirSync(outputPath,{recursive:true});
 const main=JSON.stringify(specifier(outputPath,existingMain));
 writeFileSync(resolve(outputPath,'entry.js'),[
  'import existing from '+main+';',
  'export * from '+main+';',
  'import chartbook from '+JSON.stringify(specifier(outputPath,resolve(chartbookRoot,'src/cloudflare/worker.js')))+';',
  'import {integrateChartbook} from '+JSON.stringify(specifier(outputPath,resolve(chartbookRoot,'src/cloudflare/integration.js')))+';',
  'export default integrateChartbook(existing,chartbook);',''
 ].join('\n'));
 cpSync(existingAssets,resolve(outputPath,'assets'),{recursive:true});
 cpSync(chartAssets,resolve(outputPath,'assets/chartbook'),{recursive:true});
 writeFileSync(resolve(outputPath,'review-plan.json'),JSON.stringify({baselinePath,existingMain,existingAssets,...plan,entry:'entry.js',assets:'assets',status:'requires-bundle-and-remote-verification'},null,2));
 return {entry:resolve(outputPath,'entry.js'),status:'prepared-not-deployed'};
}
