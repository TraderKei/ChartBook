# C6 운영 준비 및 백업·복원

기준일: 2026-11-25 KST. C6는 진행 중이며 원격 배포 완료 단계가 아닙니다.

## 이번에 완료한 범위

- 로컬 SQLite 전체 스냅샷 백업, 검증, 새 경로로 격리 복원 CLI
- 데이터셋 모든 버전, 관측 정정 이력, 원본 BLOB, 접수증/중복 요청 기록, 카테고리·카드·지표·그리기 보존
- SQLite integrity/foreign-key 검사, 원본 SHA-256, 백업 전체 SHA-256과 테이블별 행 수/해시 대조
- WAL 사용 중 백업, 백업 이후 변경의 격리, 손상 거부, 기존 DB/백업 및 WAL/SHM 덮어쓰기 차단

## 사용 방법

Chartbook 폴더에서 실행합니다. 기본 원본 DB는 `.chartbook/chartbook.sqlite`입니다. 합성 데모는 `$env:CHARTBOOK_DB = '.chartbook/demo.sqlite'`로 지정할 수 있습니다.

```powershell
npm run backup -- create .chartbook/backups/chartbook-20261125-01.json
npm run backup -- verify .chartbook/backups/chartbook-20261125-01.json
npm run backup -- restore .chartbook/backups/chartbook-20261125-01.json .chartbook/restored-20261125-01.sqlite
```

백업은 실행 중인 DB에도 사용할 수 있는 `VACUUM INTO` 스냅샷을 사용합니다. 기존 파일을 복사하면서 WAL을 빠뜨리는 방식이 아닙니다. JSON 번들은 SQLite 바이트를 Base64로 담으며 압축/암호화하지 않습니다. SHA-256은 손상 검출용이며 작성자 서명이나 암호화가 아닙니다. 백업에는 원본 데이터와 전체 작업 이력이 있으므로 본인이 관리하는 저장소에 보관합니다. 현재 한도는 SQLite 스냅샷 256 MiB이고 번들을 메모리에 읽습니다.

각 파일명은 새 이름이어야 합니다. 실패 시 기존 백업이나 운영 DB를 지워 재시도하지 말고, 원인을 수정한 뒤 새 경로를 사용합니다. `verify`가 성공한 파일만 복구본으로 취급합니다. 이 도구는 검증된 백업을 새 DB에 복원하며 실행 중인 서버의 DB를 바꾸지 않습니다.

복원본을 확인하려면 현재 서버를 종료한 다음 별도 PowerShell에서 실행합니다.

```powershell
$env:CHARTBOOK_DB = '.chartbook/restored-20261125-01.sqlite'
npm run dev
```

`http://127.0.0.1:4173`에서 카테고리·원자료·지표·그리기를 확인합니다. 원본으로 돌아가려면 서버 종료 후 새 셸에서 `npm run dev`를 실행합니다. 원본 DB를 유지한 채 경로를 전환하므로 복원 실패가 원본 손실로 이어지지 않습니다. 백업/복원 CLI의 출력에는 관측값과 인증정보 대신 검증 메타데이터를 출력합니다.

수집 중 접수증은 `runningImports`로 표시하며 복원할 때 완료/실패로 바꾸지 않습니다. 원래 수집 프로세스의 상태를 확인하고 필요하면 새 요청 ID로 재수집합니다. 백업 시점 이후 작업은 해당 백업에 없으므로 중요한 변경 후 별도 백업을 남겨야 합니다. 자동 예약 백업 및 외부 보관은 아직 구성하지 않았습니다.

## 실제 격리 복원 결과

2026-11-25 15:40 KST 합성 데모를 백업한 뒤 새 DB로 복원했습니다.

| 항목 | 결과 |
| --- | --- |
| 데이터셋 | 8개, 정의 이력 9행 |
| 관측 이력 | 771행 |
| 원본 BLOB / 수집 접수증 | 각각 8개 |
| 카테고리 / 카드 | 4개 / 11개 |
| 지표 / 그리기 | 3개 / 2개 |
| 전체 7개 테이블 행 수·내용 해시 | 모두 일치 |
| 진행 중 수집 | 0개 |

근거: `.chartbook/rehearsals/2026-11-25T06-40-30-618Z/evidence.json`. 같은 폴더에 `demo-backup.json`과 `restored.sqlite`를 보존합니다. `.chartbook`은 Git 제외 대상입니다. 자동 테스트는 총 35개 통과했습니다. 테스트는 정정 이력·원본·그리기·동일 요청 재시도까지 복원 후 검증합니다.

## 운영 연결의 다음 작업

현재 `src/web/server.js`는 Node HTTP, `src/data/store.js`는 `node:sqlite` 동기 트랜잭션입니다. Cloudflare Worker/D1에 그대로 올릴 수 없습니다. 또한 화면의 `/api/*`, 모듈 경로가 루트 절대 경로여서 기존 앱의 `/chartbook` 하위 경로에 연결하려면 경로 처리가 필요합니다.

1. 기존 개인용 DEV Worker에 연결할 배포 어댑터를 구현합니다. 저장 테이블은 기존 앱과 충돌하지 않도록 별도 접두사를 사용하고, D1의 비동기 실행에 맞춰 revision·명령 ID·배치 원자성을 다시 검증합니다. 동기 SQLite 호출을 이름만 바꾸는 방식으로 이식하지 않습니다.
2. `/chartbook`의 정적 파일·API·모듈 경로를 통일합니다. 기존 금융 평가 경계와 예약 작업은 그대로 둡니다. Sites 운영 버전과 DEV Worker를 혼용하지 않습니다.
3. 기존 Access 검증·owner 매핑을 재사용하고 Chartbook의 모든 API에 적용합니다. 브라우저가 보낸 owner/이메일 헤더를 신뢰하는 별도 우회 인증은 만들지 않습니다. 비로그인·다른 owner·위조/만료 자격·CSRF·Origin/Host 검증을 수행합니다.
4. DEV D1용 비파괴 마이그레이션과 복원 리허설을 마련합니다. R2를 쓰면 원본 BLOB과 인덱스의 누락/해시 대조 및 전체 복원을 검증합니다. 이번 SQLite 번들은 D1/R2 운영 백업을 대신하지 않습니다.
5. 설정된 DEV URL에서 기존 데이터와 분리된 샘플로 PC/iPhone Safari 저장 동기화, 선 이동·핀치·복원·PNG 저장을 검수합니다. 실자료는 제공자별 저장·재표시 권리와 표본 값을 대조합니다.
6. 실제 연결·검수가 끝나면 운영 URL, 배포 식별자, 인증 검증 결과, 백업 보관/복원 절차를 기록합니다.

원격 Access 인증, 고정 HTTPS URL 배포, D1/R2 복원, 실제 iPhone 검수와 제공자 이용 조건 재확인은 미완료입니다. 로컬 Host/Origin/CSRF 검증을 운영 로그인 완료로 간주하지 않습니다.

## C6-2 D1 핵심 저장·Access 경계 구현 (2026-11-25)

앞 절의 운영 연결 작업 중 **인증 경계, 정의/구성 저장, 하위 경로 처리와 Worker 번들 준비**를 구현했습니다. 원격 배포는 실행하지 않았습니다. 기존 PositionManagement 소스·설정·DB·예약 작업을 변경하지 않았습니다.

| 구현 | 파일 / 범위 |
| --- | --- |
| Access 서명·issuer·audience·만료·허용 subject 검증 | `src/cloudflare/access-auth.js`, `security-policy.js`; 기존 로컬 PositionManagement 구현을 JS로 재사용. 내부 owner와 Access subject를 분리 |
| 인증을 통과해야 정적 파일/API 제공 | `src/cloudflare/worker.js`; 헤더/이메일만으로 인증 불가, 설정 누락 시 503, 다른 origin 차단 |
| D1 핵심 저장소 | `d1-repository.js`; 데이터셋 정의 이력, 카테고리·카드·지표·그리기, owner 범위 제한 |
| 비파괴 스키마 | `migrations/0001_chartbook_core.sql`; `cb_` 접두사 5개 테이블, 기존 테이블 수정 없음 |
| 충돌·재시도 | owner revision 조건을 CHECK로 검사하고 데이터 변경·요청 영수증·revision 갱신을 한 D1 batch에 포함. 실패 시 롤백. 같은 요청 ID/본문은 기존 결과 반환 |
| 경로 | UI 모듈·API 상대 경로, 로컬 서버 `/chartbook/` 지원, `/chartbook`은 끝 슬래시로 리디렉션 |
| 번들 | `npm run build:cloudflare` → `.chartbook/cloudflare-assets`; `wrangler.example.json`은 자원 연결이 없는 검수용 예시 |

변경 API는 Access 인증 후 정확한 Origin, JSON Content-Type과 사용자 지정 헤더를 요구합니다. 이 Worker의 `same-origin-json` 표식은 비밀 토큰이 아니며, CSRF 방어는 정확한 Origin 검사와 JSON/사용자 지정 헤더의 동일 출처 제한에 의존합니다. 로컬 서버의 기존 난수 CSRF 토큰은 유지합니다.

**현재 Worker는 연결 검수용입니다.** `/api/state`, `/api/dataset`, `/api/workspace`만 D1에 연결했습니다. 관측값·원본·접수증 저장, CSV·수동·ECB 수집과 `/api/series`는 아직 미구현이며 501을 반환합니다. 화면에 연결 검수 안내를 표시합니다. 로컬 Node/SQLite 앱의 기존 수집·차트 기능은 그대로 사용할 수 있습니다. 이 부분 구현을 실사용 Worker로 배포하면 안 됩니다.

예시 설정은 `workers_dev=false`, `preview_urls=false`, `assets.run_worker_first=true`입니다. 실제 URL·D1 ID·기존 owner/Access 매핑은 소스에 넣지 않았습니다. 운영 통합 시 기존 Worker가 `/chartbook/` 요청을 이 핸들러에 연결하거나 해당 경로 전용 라우트를 구성해야 합니다. 현재 예시 Worker는 다른 경로를 404로 처리하므로 기존 앱을 그대로 대체하는 배포 대상으로 사용하지 않습니다.

### 검증 결과

- Windows Node 24.19.0, `npm test` **38개 통과**. Miniflare의 실제 로컬 D1 바인딩에서 마이그레이션·저장·동시 revision 충돌·동시 동일 요청 재시도·중간 SQL 실패의 전체 롤백·owner 격리를 검증했습니다.
- 로컬 생성 RSA 키로 정상 JWT, 잘못된 서명·issuer·audience·만료, 다른 subject, 인증 없이 정적 파일 접근을 검증했습니다. 실제 Cloudflare 로그인 성공을 검증한 것은 아닙니다.
- 앱 브라우저의 `http://127.0.0.1:4173/chartbook/`에서 홈·상세 차트와 저장된 두 그리기 복원, 콘솔 오류 없음 확인.
- `npm run build:cloudflare` 성공. 인접 프로젝트에 설치된 Wrangler 4.92.0을 도구로만 사용한 `deploy --dry-run --config wrangler.example.json` 성공. 번들 약 67 KiB. 실제 Worker 업로드·D1 원격 마이그레이션 없음.
- 운영 의존성 `jose=6.2.18`, 개발 의존성 `miniflare=4.20260730.0` 고정. 취약점 경고 해결을 위해 Miniflare 하위 `sharp=0.35.5`, `undici=7.30.1`을 overrides로 고정했고, 설치 감사 결과 0건 및 전체 테스트 재통과. 인접 프로젝트 의존성은 변경하지 않았습니다.

공식 구현 기준: [D1 batch 트랜잭션](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch), [Access JWT 검증](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/). D1 배치 실패 시 전체 롤백을 이용하며, 단순히 UPDATE 0행에 의존하지 않고 CHECK 실패로 충돌을 명시적으로 발생시킵니다.

다음 작업은 D1의 **관측 이력·원본·수집 접수증과 수동/CSV/ECB 경로**를 연결하고, SQLite 백업을 별도 D1 검수 환경으로 이전·대조하는 것입니다. 그 후 실제 기존 DEV 연결값과 보호 범위를 확인하여 배포와 기기 검수를 진행합니다.

## C6-3 관측·원본·수집 경로 D1 연결 (2026-11-25)

C6-2의 관측/수집 501 제한을 해제했습니다. `src/cloudflare/d1-data.js`와 `d1-imports.js`가 수동 입력·CSV·ECB 수집, 접수증·정정 이력, 차트 조회를 연결합니다. 기존 로컬 SQLite 저장 구조는 변경하지 않습니다.

- `0002_chartbook_observations.sql`은 owner별 `cb_imports`, `cb_observations`, `cb_raw_objects`, `cb_raw_chunks`와 조회 인덱스를 추가합니다. `0001` 이후 순서로 적용하며 기존 테이블 삭제/덮어쓰기 명령은 없습니다.
- 원본은 8 MiB까지 받고 1 MiB 이하 BLOB 조각으로 나눕니다. 전체 길이·조각 순서·SHA-256을 대조해 읽습니다. D1의 단일 행/BLOB 크기 한도를 피하면서 원본 바이트를 그대로 보존하기 위한 구성입니다. [D1 공식 제한](https://developers.cloudflare.com/d1/platform/limits/)
- D1 입력은 **요청당 최대 1,000개 관측**입니다. 초과 입력은 접수 실패로 기록하고 한도 내 원본은 보존합니다. 큰 이력은 겹치지 않는 기간/파일로 나눠 입력합니다. 이는 이번 구현의 처리 한도이며 SQLite 입력 한도와 다릅니다.
- 관측 정정은 `expectedRevision`이 현재 revision과 같아야 합니다. 원래 관측과 원본은 유지하고 새 revision을 추가합니다. 값이 동일한 입력은 중복으로 집계합니다. 결측을 0으로 채우지 않으며 기존 C1 검증·CSV 해석·ECB 계열 검증을 공유합니다.
- 접수 시작과 최종 확정은 각각 원자적 D1 batch입니다. 최종 batch에는 원본 조각·관측·접수증·명령 기록이 함께 들어갑니다. 배치에 잘못된 관측이 하나라도 있으면 관측을 남기지 않고 별도 실패 확정에서 원본을 보존합니다.
- 같은 요청 ID의 재호출은 기존 접수증을 반환합니다. 동일 요청이 동시에 들어와도 한 실행만 수집을 진행합니다. ECB 응답 이후 데이터셋 revision/활성 상태를 다시 확인하며 변경됐다면 자료를 저장하지 않습니다.
- 저장 응답 유실 시 접수증이 이미 완료됐으면 완료 결과를 반환합니다. 알려지지 않은 저장/통신 오류나 동시 편집 충돌은 실패로 단정하지 않고 `running` 상태를 유지합니다. 이전 실행이 끝났는지 확인한 뒤 새 요청 ID로 재수집할 수 있으며 관측 내용 중복 검사가 중복 저장을 막습니다. 자동 백그라운드 재개/작업 큐는 아직 없습니다.

Worker 연결 API: `/chartbook/api/state`, `/series`, `/dataset`, `/workspace`, `/ecb/register`, `/import/manual`, `/import/csv`, `/refresh`. 모두 기존 Access 경계 뒤에서 실행합니다. 기본 차트 조회는 최신 400개, `scope=detail`은 전체 최신 이력입니다. 현재 저장소는 관측 이력을 한 번에 읽어 최신/발표 시점 값을 계산하므로 대규모 장중 시계열의 페이지 처리·서버 집계 최적화는 후속 대상입니다.

ECB 네트워크 수집 함수는 Node `Buffer` 대신 `Uint8Array`를 사용하도록 바꾸어 로컬과 Worker가 공유합니다. 검수에서는 고정 ECB 형식 응답과 실패 응답을 주입했으며, 이번 단계에서 실제 ECB 네트워크 값 대사나 원격 배포를 수행한 것은 아닙니다.

### 검증

`npm test`는 전체 **42개 통과**. 로컬 Miniflare D1에서 수동/CSV 저장, 최신·과거 발표 시점 조회, 정정/중복 처리, 실패 배치의 관측 롤백과 원본 보존, 원본 분할 복원, 다른 owner 차단, 동시 동일 수집, 1,000행 초과, ECB 재호출 방지·네트워크 실패·수집 도중 정의 변경, 저장 결과 불명/성공 응답 유실을 검사했습니다. 서명된 HTTP 요청으로 수동/CSV 입력 후 상세 시계열 조회도 검증했습니다.

`npm run build:cloudflare` 및 Wrangler 4.92.0의 원격 변경 없는 `deploy --dry-run` 성공. 번들 88.75 KiB / gzip 23.66 KiB. 테스트는 로컬 합성 데이터이며 실제 D1 자원과 Access 설정은 변경하지 않았습니다.

다음 단계는 **SQLite 전체 백업을 별도 D1 검수 환경으로 옮기고 정의·원본·정정·접수증·카드·그리기를 대조하는 이전 리허설**입니다. 이후 실제 DEV 보호 범위·접속 주소를 연결하고 PC/iPhone에서 확인합니다. 현재까지의 로컬 통합/빌드 성공은 실제 운영 배포 완료를 뜻하지 않습니다.

## C6-4 SQLite 백업 → 로컬 D1 격리 이전·대조 (2026-11-25)

검증된 백업 번들을 새 폴더에 복원하고 로컬 Miniflare D1으로 이전하는 실행 도구를 추가했습니다. **원격 Cloudflare에 연결하지 않는 리허설 전용 명령**입니다.

```powershell
npm run rehearse:d1 -- .chartbook/backups/chartbook-20261125-01.json .chartbook/d1-rehearsals/new-run
```

대상 폴더는 존재하지 않는 새 경로여야 합니다. 기존 폴더/owner와 실패한 이전 상태를 덮어쓰지 않습니다. 폴더에는 복원된 `source.sqlite`, 로컬 D1 영속 파일이 있는 `d1/`, 성공 시 `evidence.json`이 남습니다. 실패 시 증거와 부분 저장 상태를 보존하며 새 경로에서 다시 검수합니다. 원본 백업·기존 DB는 수정하지 않습니다. 개인정보/금융자료가 포함될 수 있으므로 결과 폴더 전체는 `.chartbook`처럼 Git 제외 위치에 보관합니다.

### 보존 및 검증

- 원래 데이터셋 ID·정의 revision, 관측 ID·revision·발표/수신 시각·원본 참조, 접수 ID·상태·내용을 그대로 복사합니다. 수동 재입력 방식이 아니므로 관측 시각과 원본을 새로 만들지 않습니다.
- 원본 BLOB을 D1 조각 저장으로 바꾼 뒤 다시 조립해 **모든 바이트가 동일한지** 비교합니다.
- 카테고리·카드 순서·표시 설정·지표·직선/채널의 payload를 그대로 보존합니다.
- 원래 데이터셋 명령과 차트북 명령은 `cb_legacy_commands`에 종류별로 보존합니다. 원래 요청 ID와 내용으로 재시도하면 당시 결과를 반환하며, 같은 ID의 다른 내용은 거부합니다. SQLite에서 분리됐던 두 명령 공간의 ID를 임의로 합치지 않습니다.
- 원본과 대상의 owner 컬럼/테이블 구조 차이를 정규화한 뒤, 7개 논리 집합의 행 수와 내용 해시를 대조합니다. 이전 백업 문서의 물리 테이블 해시와 정규화 해시는 서로 계산 기준이 다릅니다.
- 원격 이전을 위한 일반 명령이 아닙니다. 데이터가 없는 격리 대상에만 사용하며, 실행 중 앱/수집 작업과 공유하는 D1에서 사용하지 않습니다.

`migrations/0003_chartbook_transfer.sql`은 `cb_legacy_commands`와 `cb_migrations`를 추가합니다. Worker와 저장소에 이 마이그레이션이 필요합니다. 이전 상태는 `copying → verified`이며 실패는 `failed`로 기록합니다. `verified`가 아닌 이전 데이터에 대한 Worker API 요청은 503으로 차단합니다. 이미 서비스 중인 다른 owner는 그대로 유지합니다. 전체 데이터 복사는 100개 SQL 단위 batch로 진행하므로 전체 이전 자체가 하나의 트랜잭션은 아닙니다. 검증 상태와 격리 대상 원칙으로 부분 이전 자료가 정상 데이터로 제공되는 것을 방지합니다.

### 실제 실행 결과

2026-11-25 16:18 KST, 앞서 만든 데모 백업을 `.chartbook/d1-rehearsals/20261125-01`로 이전했습니다.

| 항목 | 결과 |
| --- | --- |
| 정의 이력 | 9행 |
| 관측 이력 | 771행 |
| 수집 접수증 / 원본 | 각각 8개 |
| 데이터셋 명령 / 차트북 명령 | 9개 / 13개 |
| 카테고리 / 카드 | 4개 / 11개 |
| 지표 / 그리기 | 3개 / 2개 |
| 논리 집합 대조 | 전체 7개 일치 |
| 로컬 D1 종료·재개 후 재대조 | 통과 |
| 원격 자원 변경 | 없음 |

근거 파일: `.chartbook/d1-rehearsals/20261125-01/evidence.json`. 원본 백업 SHA-256은 `1acde1ca883bd636d048c5983d1cf99192f296cf2ec0fe2d5c6ced4073505d12`입니다.

자동 테스트 **45개 통과**. 이전 후 예전 요청 재시도와 새 revision 저장, 기존 owner/실패 owner 재이전 거부, 부분 실패 상태 보존, payload·원본 손상 검출을 추가했습니다. Worker의 copying/failed 상태 차단과 verified 상태 재개도 검사했습니다.

다음은 실제 DEV 연결값·Access 보호 범위를 확인하고, 검토된 배포 설정과 원격 백업·이전 절차를 마련하는 단계입니다. 아직 원격 D1 마이그레이션·자료 이전·Worker 배포·실제 iPhone 접속 검수는 하지 않았습니다.

## C6-5 DEV 접속 경계 확인·통합 사전 점검 (2026-11-25)

기존 DEV의 `/`, `/chartbook/`, `/chartbook/api/state`에 인증정보 없는 GET 요청을 보내 모두 **302 → js-pm.cloudflareaccess.com** 응답을 확인했습니다. 리디렉션의 토큰/쿼리와 응답 본문은 기록하지 않았습니다. 이는 해당 경로에 로그인 장벽이 있음을 보여주지만, 허용 계정 정책·실제 D1 대상·Chartbook 배포 여부를 입증하지 않습니다.

`wrangler whoami`는 **미로그인** 상태였습니다. 현재 PC의 다음 설정 파일도 없습니다.

- `Chartbook/.cloudflare-local/development.json`
- `PositionManagement/.cloudflare-local/development.json`
- `PositionManagement/handoff-local/development.json`

기존 `PositionManagement/dist-cloudflare/server/wrangler.json`은 account/owner/Access/DB가 연결되지 않은 미설정 빌드입니다. 실제 설정값을 추정하거나 기존 owner를 새로 만들지 않았고, 원격 migration·배포·자료 이전은 실행하지 않았습니다.

### 추가한 도구

```powershell
npm run check:cloudflare
# 파일이 다른 위치에 있을 때:
npm run check:cloudflare -- <기존-development.json-경로> <설정된-기존-wrangler.json-경로>
```

`src/operations/dev-preflight.js`는 DEV 전용 자원, 알려진 운영 자원과 분리, 정확한 Access 선언 origin, 기존 owner/subject 매핑, 설정된 baseline Worker/D1, worker-first 정적 파일 보호, 예약 작업·Workflow 설정 일치를 검사합니다. 출력에는 실제 owner·Access AUD·D1 ID·토큰을 포함하지 않습니다. 결과는 `.chartbook/deployment/preflight.json`입니다. 현재 결과는 `SETTINGS_FILE_MISSING`이며 성공으로 표시하지 않습니다.

`src/cloudflare/integration.js`는 기존 Worker의 다른 경로와 이벤트 핸들러를 유지하면서 `/chartbook` 및 `/chartbook/*`만 Chartbook으로 연결하는 조합 함수입니다. Chartbook 정적 파일은 합쳐진 asset 디렉터리의 `/chartbook/*`로 분리합니다. 전체 통합 빌드에는 기존 Worker의 Workflow 클래스 등 named export도 그대로 재노출해야 합니다. 이 함수만으로 기존 배포를 대체하지 않습니다.

`integrationFragment()`는 검증된 baseline에서 `CHARTBOOK_DB` 바인딩 추가와 필요한 migration 목록만 제시하고, 기존 Cron·Workflow·R2·서비스 바인딩을 변경하지 않습니다. 기존 DB의 `cb_` 테이블 사용을 제안하는 **검토용 구성 조각**이며, 완성된 배포 설정이나 원격 적용 명령이 아닙니다. 로컬 빌드가 현재 활성 원격 Worker와 일치하는지는 로그인 후 별도 확인해야 합니다.

### 검증 및 다음에 필요한 입력

신규 테스트 3개는 자원/인증 매핑 오류 거부, 기존 예약 작업·서비스 보존, Chartbook 전용 경로·asset 분기를 검증합니다. 전체 회귀 테스트는 **48개 통과**입니다. 읽기 전용 원격 확인 근거는 `.chartbook/deployment/remote-check.json`에 있습니다.

후속 원격 확인을 위해 기존 PC의 `development.json`을 이 프로젝트의 Git 제외 폴더 `.cloudflare-local/development.json`에 복사하거나 기존 파일의 로컬 경로를 제공해야 합니다. **토큰·비밀번호를 채팅으로 전달할 필요는 없습니다.** 이 PC에서 정상 Wrangler 로그인이 필요하며, 사용자가 터미널에서 기존 도구의 `login`을 실행할 수 있습니다.

```powershell
node ..\PositionManagement\node_modules\wrangler\bin\wrangler.js login
```

이후 기존 계정·D1·Access 정책과 활성 배포 구성을 읽기 전용으로 대조하고, 현재 DEV의 백업과 새 통합 빌드를 준비합니다. 설정 파일·로그인·현재 배포 baseline이 확인되기 전에는 기존 Worker를 덮어쓰지 않습니다.


## 현재 배포 방향 — Chartbook 독립 서비스 (2026-11-26)

Chartbook 전용 Worker·D1·URL·Access 앱으로 배포합니다. PositionManagement의 설정 파일, PM_OWNER_SUBJECT, DB, Wrangler 설치를 요구하지 않습니다. 아래 과거 C6 통합 기록은 이 결정 이전의 이력입니다.

로컬 개발은 기존대로 `npm run dev`를 사용합니다. 독립 배포 설정은 `.cloudflare-local/development.json`이며, 로컬 안내는 같은 폴더의 SETUP.txt에 있습니다. 모든 연결값을 채운 뒤 `npm run check:cloudflare`, `npm run check:cloudflare -- --write-config`, `npm run build:cloudflare` 순서로 점검·설정 생성·정적 파일 빌드를 진행합니다. 생성된 `wrangler.local.json`은 Git에서 제외됩니다. 명령은 원격 자원을 변경하지 않습니다.

인증 변수는 CHARTBOOK_*만 사용합니다. ownerId는 Chartbook 내부의 고정 사용자 키이며 Access subject와 별도입니다. 기본 경로는 /chartbook/이고 루트 /는 인증 후 그곳으로 이동합니다. Access 정책은 전용 origin 전체를 보호해야 하며 Worker도 모든 요청의 JWT를 검증합니다. 기존 integration.js는 추후 조합용으로만 남겨 두었고 현재 entrypoint에서 사용하지 않습니다.

아직 원격 자원을 만들거나 배포하지 않았습니다. 계정 ID·전용 D1 ID·URL·Access 연결값은 확인 후 입력해야 합니다. 독립 자원 여부와 실제 Access 정책은 로컬 사전점검만으로 보증하지 않습니다. Wrangler는 향후 이 프로젝트 자체 개발 의존성으로 설치할 예정이며, 인접 프로젝트 CLI를 사용하지 않습니다.


검증 결과: 전체 테스트 48개 통과, Cloudflare 정적 파일 빌드 성공. 루트 리디렉션 전 인증, PM_*만 제공한 환경의 실행 거부, 전용 자원 구성 및 기존 통합 설정 거부를 확인했습니다. 실제 로컬 설정 점검은 ACCOUNT_ID_MISSING으로 중단되며 이를 배포 준비 완료로 표시하지 않습니다.


## 현재 배포 방향 — 기존 Worker·DB 공유 (2026-11-26)

Chartbook은 별도 코드 프로젝트로 개발하고, PositionManagement와 하나의 Worker·D1·Access 로그인을 공유합니다. /chartbook 및 /chartbook/*만 Chartbook으로 보내며 루트와 나머지 경로, 기존 예약 작업은 호스트 앱이 처리합니다. DB는 기존 DB 바인딩을 재사용하며 Chartbook 테이블만 cb_ 접두사로 구분합니다.

Chartbook 전용 development.json이나 새 Cloudflare 자원은 필요하지 않습니다. 통합 어댑터가 기존 PM_* 값을 CHARTBOOK_*에 전달하고, DB를 CHARTBOOK_DB에 전달합니다. 별도의 owner를 만들지 않습니다. 이전 독립 배포 안내는 폐기되었으며 아래 단계별 기록은 과거 이력입니다.

로컬 개발: `npm run dev`

통합 준비:
1. `npm run check:cloudflare -- <기존에 설정된 wrangler.json 경로>`
2. `npm run build:cloudflare`
3. `npm run prepare:integration -- <동일 wrangler.json 경로> <새 출력 폴더>`

기본 baseline 경로는 ../PositionManagement/dist-cloudflare/server/wrangler.json입니다. 준비 도구는 기존 빌드를 읽기만 하며 합쳐진 entry.js, assets, review-plan.json을 새 폴더에 만듭니다. entry.js는 기존 named export(Workflow 클래스 포함)와 기본 이벤트 핸들러를 보존합니다. 기존 asset의 /chartbook 충돌이나 출력 폴더 재사용은 거부합니다.

이는 검토용 빌드 입력이며 배포 가능한 번들/설정 생성이나 원격 migration을 실행하지 않습니다. 현재 활성 DEV와 baseline을 대조한 후 기존 빌드 옵션·바인딩·경로를 보존하는 번들 검증, 공유 D1 백업, cb_ migration 적용, 통합 배포 순서로 진행해야 합니다. Chartbook의 worker.js나 wrangler.example.json만 기존 Worker에 배포하면 안 됩니다. 공유 DB의 기존 migration 디렉터리를 Chartbook 것으로 교체하지 않습니다.

현재 로컬 baseline은 연결값이 비어 있어 CONFIGURED_BASELINE_REQUIRED로 중단됩니다. 기존 DEV의 실제 연결값을 복원해야 하며 새 계정·DB를 만들 필요는 없습니다.


검증: 전체 테스트 48개 통과, 정적 파일 빌드 성공. 통합 진입점의 Workflow named export, 기존 이벤트/경로, 공유 owner/DB 전달, 인증 누락 거부, asset 충돌 거부를 확인했습니다. 실제 baseline으로 실행한 check:cloudflare와 prepare:integration은 CONFIGURED_BASELINE_REQUIRED로 중단되었으며 원격 변경은 없습니다.


## C6 공유 Worker 실제 빌드 로컬 리허설 (2026-11-26)

현재 PC는 Wrangler 미로그인이고 기존 DEV 연결 파일이 없습니다. 원격 설정 복원·배포 대신 기존 PositionManagement의 dist-cloudflare/server/index.js와 Chartbook을 실제로 번들링해 로컬 Worker 런타임에서 시작했습니다. 기존 빌드/소스는 변경하지 않았습니다.

명령: npm run rehearse:integration

기본적으로 인접 PositionManagement에 설치된 esbuild를 읽어서 사용합니다. 경로를 지정할 때는 npm run rehearse:integration -- <baseline wrangler.json 경로> <esbuild 모듈 경로>를 사용합니다. 출력은 .chartbook/integration-rehearsals/<시각>에 생성하며 실제 계정/DB 대신 가상 로컬 바인딩만 사용합니다. 배포 설정은 생성하지 않습니다.

검증 결과: PositionManagementWorkflow와 default export 보존, 루트 / 및 /chartbook/ 및 /chartbook/api/state의 비로그인 요청 모두 401. 근거: .chartbook/integration-rehearsals/1795654161069/evidence.json.

프레임워크의 동적 import 때문에 로컬 런타임에는 번들 모듈을 명시적으로 등록했습니다. 로그인 후 실제 호스트 페이지의 동적 모듈 로딩과 Workflow 실행은 이 검증에 포함되지 않습니다. 이 번들을 검증 완료된 배포물로 간주하면 안 됩니다. 다음 원격 단계에는 Wrangler 로그인 후 활성 DEV 구성 조회, 공유 DB 백업 및 통합 배포 설정 대조가 필요합니다.

전체 회귀 테스트 49개 통과. 추가 테스트에서는 Chartbook migration 반복 적용과 서명된 API 쓰기 후 공유 D1의 기존 호스트 테이블/행이 유지되고, 기존 owner 및 DB가 사용되는 것을 확인했습니다. 이는 로컬 테스트 데이터 검증이며 실제 원격 금융자료 검증은 아닙니다.
