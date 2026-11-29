import { cpSync,mkdirSync,copyFileSync,writeFileSync } from 'node:fs';
const destination='.chartbook/cloudflare-assets';mkdirSync(destination,{recursive:true});
cpSync('src/web/public',destination,{recursive:true});
copyFileSync('src/chart/engine.js',destination+'/chart-engine.js');copyFileSync('src/chart/drawings.js',destination+'/drawings.js');
writeFileSync(destination+'/_headers','/*\n  Cache-Control: private, no-store\n');
console.log('Cloudflare 정적 파일 준비 완료. 배포는 실행하지 않았습니다.');
