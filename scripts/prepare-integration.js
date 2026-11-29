import {prepareIntegration} from '../src/operations/prepare-integration.js';
try {
 const result=prepareIntegration({baselinePath:process.argv[2]||'../PositionManagement/dist-cloudflare/server/wrangler.json',outputPath:process.argv[3]||'.chartbook/integrated-'+Date.now()});
 console.log(JSON.stringify(result));
} catch(error){console.error(error.code||error.message);process.exitCode=1;}
