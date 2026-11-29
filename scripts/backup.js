import { resolve } from 'node:path';
import { createBackup, verifyBackup, restoreBackup } from '../src/data/backup.js';
const [command,...args]=process.argv.slice(2);
try {
  let result;
  if(command==='create' && args.length===1) result=createBackup(resolve(process.env.CHARTBOOK_DB || '.chartbook/chartbook.sqlite'),args[0]);
  else if(command==='verify' && args.length===1) result=verifyBackup(args[0]);
  else if(command==='restore' && args.length===2) result=restoreBackup(args[0],args[1]);
  else throw new Error('사용법: npm run backup -- create 백업.json | verify 백업.json | restore 백업.json 새DB.sqlite');
  console.log(JSON.stringify(result,null,2));
} catch(error) { console.error(error.message);process.exitCode=1; }
