# 집 PC에서 이어서 진행하기

기준일: 2026-11-29 KST. 저장소: https://github.com/TraderKei/ChartBook

이 문서가 현재 작업 방향의 기준입니다. README 및 C6_OPERATIONS.md의 단계별 설명에는 과거의 미완성 상태와 잠시 검토했던 독립 배포 방식이 남아 있습니다. 다음 작업은 기능 추가가 아니라 기존 서비스 통합 배포와 운영 검수입니다.

## 1. 현재 완료 상태

- 로컬 차트북: 카테고리/전체 차트, 데이터셋 관리, 관측 표/갱신 기록 검색, CSV 검사/저장, 수동 입력, ECB 및 CDS 어댑터.
- 상세 차트: SMA/EMA, Bollinger, Price Channel, 직선/평행 채널, 카드별 저장.
- 백업/격리 복원 및 로컬 D1 이전 리허설, Access JWT 검증, 기존 Worker 통합 어댑터.
- 자동 테스트 66개 통과, 정적 파일 빌드 통과. 브라우저에서 CSV/검색/지표·직선 저장/좁은 화면 등을 직접 검수.
- 최근 수정: 시계열 조회 실패 캐시를 제거해 연결 복구 후 재조회 가능. 한국어 연결 오류 안내. 회귀 테스트 2개 추가.

아직 실제 Cloudflare 배포·공유 D1 변경을 하지 않았습니다. 실제 iPhone/Safari와 원격 인증·수집 검수도 남았습니다. 브라우저 검수 범위는 BROWSER_QA_20261129.md를 참고하세요.

## 2. 집 PC에서 먼저 실행하기 (Windows PowerShell)

Git과 Node.js를 준비합니다. 회사 검증 버전은 Node 24.19.0이며 package.json 최소 요구 버전은 22.13.0입니다. 가능하면 검증한 Node 24 계열을 사용하세요.

```powershell
# 원하는 상위 작업 폴더에서 실행
 git clone https://github.com/TraderKei/ChartBook.git Chartbook
 cd Chartbook
 node --version
 npm.cmd ci
 npm.cmd test
 npm.cmd run build:cloudflare
 npm.cmd run dev
```

브라우저에서 http://127.0.0.1:4173/ 를 엽니다. PowerShell의 npm.ps1 실행 정책 오류를 피하도록 npm.cmd를 사용합니다. 실행 중 서버는 Ctrl+C로 종료합니다. node:sqlite experimental 경고가 출력될 수 있습니다. 테스트 실패가 있으면 원인을 확인하고 배포를 진행하지 마세요.

처음 복제한 저장소에는 사용자 데이터가 없으므로 빈 차트북이 정상입니다. 합성 예시를 보려면 새 터미널에서 프로젝트 폴더로 이동한 후:

```powershell
$env:CHARTBOOK_DB = '.chartbook/home-demo.sqlite'
node scripts/seed-demo.js
$env:PORT = '4181'
npm.cmd run dev
```

접속 주소는 http://127.0.0.1:4181/ 입니다. 합성 데이터이며 실제 시세가 아닙니다. 이 터미널의 환경 변수는 그 터미널에만 적용됩니다. 종료 후 기본 설정으로 돌아가려면 새 터미널을 사용하세요.

## 3. Git에 포함되지 않은 파일

- node_modules: npm.cmd ci로 복원.
- .chartbook: 사용자 SQLite, 원본, 백업, 합성 검수 DB, 빌드 출력과 리허설 근거.
- .cloudflare-local, .env*, .dev.vars*, .wrangler, wrangler.local.json: 로컬 설정/인증 관련 파일.
- 인접 PositionManagement 프로젝트, 그 프로젝트의 빌드 및 의존성.

소스 복제만으로 회사 PC의 카테고리·관측·그리기 데이터가 집으로 옮겨지지 않습니다. 기존 데이터가 필요하면 회사 PC에서 실제 사용 DB를 선택해 백업한 뒤 별도 비공개 경로로 가져오세요. 공개 GitHub에는 올리지 않습니다. 실행 중 SQLite 파일 하나만 복사하면 WAL에 남은 데이터가 누락될 수 있으므로 백업 도구를 사용하세요.

회사 PC의 기본 DB 백업 예:

```powershell
# CHARTBOOK_DB 환경 변수가 별도 DB를 가리키는지 먼저 확인
npm.cmd run backup -- create .chartbook/backups/home-transfer.json
npm.cmd run backup -- verify .chartbook/backups/home-transfer.json
```

집 PC에서 전달받은 백업을 .chartbook/backups/home-transfer.json에 둔 경우:

```powershell
npm.cmd run backup -- verify .chartbook/backups/home-transfer.json
npm.cmd run backup -- restore .chartbook/backups/home-transfer.json .chartbook/home-restored.sqlite
$env:CHARTBOOK_DB = '.chartbook/home-restored.sqlite'
npm.cmd run dev
```

복원 대상은 새 파일이어야 합니다. 백업은 암호화되지 않은 자료이므로 안전한 개인 경로로 전달하세요. 이 백업 생성/이동은 저장소 업로드 작업에서 자동 수행하지 않았습니다.

## 4. 최종 배포 구조 — 반드시 유지

Chartbook은 별도 소스 프로젝트이지만 기존 PositionManagement의 Worker·D1·Access를 공유합니다. 새 Worker/DB/사용자 owner를 임의로 만들지 않습니다.

- /chartbook 및 /chartbook/* 요청만 Chartbook으로 연결.
- 루트 /와 기존 API는 PositionManagement가 처리.
- 기존 DB 바인딩을 내부 CHARTBOOK_DB에 전달, cb_ 테이블로 기존 테이블과 분리.
- 기존 PM_* 인증 설정을 CHARTBOOK_*에 매핑. 기존 owner와 Access sub는 서로 다른 식별자이며 그대로 보존.
- 기존 Cron, Workflow 클래스와 named export, 서비스/R2 바인딩 유지.
- src/cloudflare/worker.js 또는 wrangler.example.json만 기존 Worker에 배포하면 안 됩니다. 기존 앱을 덮어씁니다.

## 5. 다음 작업: 기존 환경 연결 복원

집 PC에서 기존 PositionManagement 프로젝트도 확보해야 합니다. 권장 배치는 공통 상위 폴더 아래 Chartbook과 PositionManagement를 나란히 두는 방식입니다. 기존 프로젝트 저장소 URL은 이 저장소에서 정하지 않으므로 사용자가 보유한 실제 프로젝트를 가져오세요. Chartbook 단독 로컬 실행/테스트에는 인접 프로젝트가 필요 없지만 통합 준비에는 필요합니다.

기존 프로젝트의 지침대로 의존성을 설치합니다. 기본 통합 도구는 ../PositionManagement/node_modules의 Wrangler/esbuild와 dist-cloudflare 빌드를 사용합니다.

```powershell
# Chartbook 폴더에서, 인접 프로젝트 의존성 설치 후
node ..\PositionManagement\node_modules\wrangler\bin\wrangler.js login
node ..\PositionManagement\node_modules\wrangler\bin\wrangler.js whoami
```

로그인이 정상이어도 배포 준비 완료는 아닙니다. 다음을 원격에서 읽기 전용으로 확인합니다.

1. 실제 DEV Worker 이름·계정·접속 origin과 현재 활성 배포 버전.
2. DB 바인딩의 실제 D1 ID/이름, 기존 R2·서비스·Cron·Workflow 전체 설정.
3. 기존 PM_OWNER_SUBJECT, PM_ACCESS_SUBJECT, PM_ACCESS_TEAM_DOMAIN, PM_ACCESS_AUD, PM_PUBLIC_ORIGIN 및 PM_ENVIRONMENT 값. Secret 값은 조회가 안 될 수 있으므로 기존 안전한 설정 원본에서 복원.
4. Access 정책이 기존 앱과 /chartbook/ 전체를 보호하는지, 허용 사용자가 정확한지.
5. 로컬 기존 앱 소스/빌드가 현재 DEV 배포와 맞는지. 맞지 않으면 기존 앱 최신 버전부터 확보.

회사 PC의 기존 dist-cloudflare/server/wrangler.json은 실제 연결값이 없는 미설정 빌드였으며 check:cloudflare는 CONFIGURED_BASELINE_REQUIRED로 중단됐습니다. 그 값을 실제 설정으로 간주하거나 placeholder를 그대로 배포하지 마세요. 기존 프로젝트의 configured build 절차로 연결값이 채워진 baseline을 만듭니다. 민감한 연결값/토큰을 채팅 또는 공개 저장소에 붙여넣지 않습니다.

## 6. 통합 빌드와 배포 전 검증

Chartbook 폴더에서:

```powershell
npm.cmd run check:cloudflare
npm.cmd run build:cloudflare
npm.cmd run prepare:integration
npm.cmd run rehearse:integration
```

기본 baseline은 ../PositionManagement/dist-cloudflare/server/wrangler.json입니다. 다른 파일은 각 스크립트 첫 인수로 지정할 수 있습니다. prepare:integration의 두 번째 인수는 새로운 출력 폴더, rehearse:integration의 두 번째 인수는 esbuild 모듈 경로입니다.

- check:cloudflare: 로컬 설정 검증. 원격 정책이나 실제 DB를 검증한 것으로 간주하지 않음.
- prepare:integration: 새 폴더에 entry.js, 합쳐진 assets, review-plan.json을 생성. 기존 프로젝트 수정 없음. 기존 /chartbook asset 충돌과 출력 폴더 재사용은 거부.
- rehearse:integration: 기존 실제 호스트 빌드+Chartbook을 로컬 번들링. 가상 바인딩으로 비로그인 차단과 export를 검사. 원격 연결값을 쓰지 않음.
- 현재 prepare 결과는 검토용 입력이며 완성된 배포 설정이 아님. 기존 framework 동적 모듈, chunk/asset 경로, compatibility 옵션, no_bundle, migrations 설정과 모든 바인딩을 보존하는 최종 번들/설정 작업이 남아 있음.
- 로컬 리허설은 로그인 후 호스트 화면의 모든 동적 import와 실제 Workflow 실행까지 보증하지 않음. 이 구간을 추가로 검증해야 함.

이 단계의 Codex 작업은 기존 baseline을 기준으로 최종 통합 배포 구성을 만들고, 실제 배포 없이 번들 검증을 통과시키는 것입니다. 설정과 코드가 준비되기 전에는 기존 Worker에 배포하지 않습니다.

## 7. 공유 D1 백업·스키마·자료 이전

먼저 실제 공유 D1의 백업과 현재 Worker 배포 버전을 보존하고 복원 방법을 준비합니다. SQLite 백업 도구는 원격 공유 D1 전체 백업을 대신하지 않습니다.

추가할 Chartbook SQL은 migrations/0001_chartbook_core.sql, 0002_chartbook_observations.sql, 0003_chartbook_transfer.sql 순서입니다. 기존 앱의 migration 디렉터리/이력과 혼합하거나 파일 번호 충돌을 만들지 않도록 기존 체계와 대조하세요. 현재 스크립트는 원격 migration을 자동 적용하지 않습니다.

기존 로컬 Chartbook 데이터를 가져갈 경우 먼저 별도 로컬 D1에서 대조:

```powershell
npm.cmd run rehearse:d1 -- .chartbook/backups/home-transfer.json .chartbook/home-d1-rehearsal-01
```

리허설의 rehearsal-owner를 실제 owner로 사용하지 않습니다. 실제 이전은 기존 PM_OWNER_SUBJECT에 맞추고, 기존 cb_ 데이터가 있으면 덮어쓰기 대신 상태를 조사해야 합니다. 원격 이전 전용 실행 도구는 아직 없으므로 별도 구현/검증이 필요합니다. 복원본의 정의·관측·원본 해시·카드·그리기를 대조합니다.

## 8. 최종 완료 기준

- 통합 배포 후 기존 PositionManagement 홈/API/예약 작업/Workflow 정상.
- 같은 URL의 /chartbook/에서 인증된 사용자만 접근. 비로그인·허용되지 않은 사용자 차단.
- CSV/수동/외부 수집, 오류 후 재시도, 설정 저장/재접속 검증.
- 기존 DB 자료 보존 및 Chartbook 자료 이전 대조.
- 실제 iPhone Safari: 카드/검색/상세, 터치 확대·이동, 직선·채널, 저장/재접속, 가로 화면 검수.
- 실패 시 기존 Worker와 DB 복원 절차를 실행할 수 있음.

회사 방화벽 문제는 집 PC에서 재확인하며, TLS 검증이나 회사 보안 정책을 우회하지 않습니다.

## 9. 집 PC의 Codex에 전달할 작업 문구

> docs/HOME_PC_HANDOFF.md와 docs/BROWSER_QA_20261129.md를 읽고 이어서 진행해줘. Chartbook 소스는 별도 프로젝트로 유지하되 기존 PositionManagement Worker·D1·Access를 공유한다. 로컬 테스트부터 확인하고, 기존 DEV의 실제 구성과 활성 배포를 읽기 전용으로 대조한 뒤 통합 배포 설정과 백업·이전 절차를 준비해줘. 기존 앱·Cron·Workflow를 보존하고, Chartbook 단독 Worker로 덮어쓰지 말아줘. 실제 연결값이 없으면 추정하지 말고 확인해줘.
