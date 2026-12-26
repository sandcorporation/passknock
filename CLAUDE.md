# passknock

AI 에이전트의 로그인을 휴대폰 입력으로 이어 주는 셀프 호스팅 서비스. 명세는 이슈 #1·#28. `README.md`(영어)와 `README.ko.md` 는 절과 명령이 같게 함께 고친다.

## 폴더
| 곳 | 내용 |
|---|---|
| `protocol/` | 메시지 형식(버전 `v`), 요청·답의 서명과 암호화, 페어링(`join`·`approve`·`voucher`), 기기 서명 호출, IndexedDB 키 보관소. 서버·확장·휴대폰 웹이 같이 쓴다. 깔린 확장·서버는 판이 달라 서버→확장은 선택 항목만 더하고, 확장→서버의 새 항목·값은 `maxFormat`(`MESSAGE_FORMAT`)을 알린 서버에만 보낸다 |
| `server/src/` | `serve`(시작 순서·주소 알림) · `tailscale`(주소 읽기) · `qr` · `auth`(토큰·기기 서명) · `oidc`·`web-login`(로그인·휴대폰 등록) · `install-code` · `pairing`·`pairing-api`(페어링 중계) · `requests`(요청 수명) · `extension-link`(웹소켓) · `phone-api`·`manage-api`(기기·토큰·기록) · `update-check`(갱신 물음: 컨테이너 안 유닉스 소켓) · `revocation`(폐기) · `push`·`push-api`·`push-transport`(알림, 공개 호스트만) · `mcp` · `db` · `clock` |
| `server/web/` | 휴대폰 웹. `vault`(저장 DB `passknock-saved`·공개키 봉하기, 개인키는 패스키 PRF 로 감쌈)·`remember`(요청 하나의 저장·승인 판단, 떠 있는 지문 창 거두기, 저장값 지우기)·`enroll`(미등록 화면, 서버의 `/auth/options` 를 따른다)·`registration`(모르는 기기 401)·`outdated`(서버의 휴대폰 웹이 새 판이면 다시 열기, 판 값은 `scripts/build.ts` 가 넣는다), `public/`(CSS·manifest·아이콘), `sw.ts`(알림만) |
| `extension/src/` | `options`(설정·페어링 화면) · `login`(순서·화면마다 새 묶음) · `tabs`(전용 탭) · `settle`(누른 뒤 다음 화면) · `page/`(칸 찾기·입력·막는 것) · `connection`(서버) · `browser`(시험용 경계) |
| `e2e/` | Playwright Chromium, 시험 로그인 사이트 `site/`. 공격 `attack.spec`(감지기·휴대폰 저장소 검색기 `leaks`, 건수 표 `counts-reporter` → 잡 요약)·거절 `refusals.spec`·버전 `compat.spec`(지금 릴리스는 `release.ts`) |
| `scripts/` | `build`·`pack-extension`, `ci/`(PR 검사의 계획·판정 `gate.ts`, 공개 저장소 검사, actionlint, 이미지·단일 실행 파일 확인), `test/`(README·환경변수·스토어·워크플로·`updater.sh` 검사) |
| `tailscale/` · `docs/store/` | `docker-compose.tailscale.yml` 의 Funnel 설정 · 스토어 글·개인정보 |
| `auto-update/` | `docker-compose.auto-update.yml` 의 `updater` 가 도는 셸(설치 폴더를 `/project` 로 읽고, 도는 컨테이너의 compose 라벨로 `passknock` 만 바꾼다. 새 이미지인지는 ID 가 아니라 플랫폼 이미지 내용으로 견준다. containerd 저장소의 ID 는 index digest 다) |

## 명령 (Node 24, `corepack enable` 뒤 `pnpm install`)
- `pnpm lint` · `pnpm typecheck` · `pnpm test`(단위) · `pnpm e2e`(묶기·지금 릴리스 받기 포함, 도커 필요)
- `pnpm store:shots` 스토어 그림(`docs/store/images/`)을 다시 찍는다(`e2e/store-shots.ts`, `openssl` 필요. 시험·PR 검사에는 없다)
- 가짜 OIDC 는 `server/test/fake-oidc.ts`(단위·e2e 공용)
- `pnpm build` 확장 `extension/dist`, 휴대폰 웹 `server/web/dist`
- `pnpm pack:extension` `dist/passknock-extension.zip`(스토어에도 내는 것, 버전 `1.0.<커밋 수>`. 스토어 글·개인정보는 `docs/store/`, 권한을 바꾸면 함께) · `scripts/ci/actionlint.sh` · `node scripts/ci/public-check.ts` · `node scripts/ci/sea-smoke.ts`(build 뒤, 단일 실행 파일로 묶어 띄우기) · `scripts/ci/image-smoke.sh`(도커) · `node scripts/ci/update-smoke.ts`(도커, 자동 갱신. PR 검사는 overlay2·containerd 저장소에서 한 번씩)
- compose 는 `.env.example` 의 키. 이미지 안에서도 protocol 은 workspace 링크로 둔다
- `pnpm start` 환경변수 `PASSKNOCK_PUBLIC_URL`(비면 `PASSKNOCK_TAILSCALE_SOCKET` 에서 읽는다. 겹친 `docker-compose.tailscale.yml` 이 정한다), `PASSKNOCK_DB`, `PASSKNOCK_PORT`(기본 8080), OIDC(선택. 넷이 모두 비면 설치 코드만으로 등록, 하나라도 있으면 넷 다) `PASSKNOCK_OIDC_ISSUER`·`_CLIENT_ID`·`_CLIENT_SECRET`, `PASSKNOCK_ALLOWED_USERS`(쉼표. `@` 가 있으면 확인된 이메일, 없으면 `sub`). 제공자의 redirect URI 는 `<공개 주소>/auth/callback`
- `passknock prepare-update`(이미지 안, `PASSKNOCK_DB`) 도는 서버에 바꿔도 되는지 묻는다. 0 이면 60초 동안 새 요청을 받지 않고, 3 은 열린 요청, 1 은 답 없음, 2 는 모르는 옛 판. `updater` 의 주기는 `PASSKNOCK_UPDATE_INTERVAL`(초, 기본 300)
- `pnpm install-code`(이미지 안에서는 `passknock install-code`) 새 설치 코드(`PASSKNOCK_DB`). 휴대폰이 없으면 시작할 때도 낸다
- 서버는 묶지 않고 Node 타입 지우기로 돈다: import 는 `.ts` 확장자, `enum`·매개변수 속성 금지. 실행 파일로도 묶이므로 시작 코드에 최상위 `await` 금지, `import.meta.url` 과 휴대폰 웹 파일 읽기는 `static.ts` 만, 운영 의존성에 네이티브 모듈 금지

## 시험
- 한도: 단위 1초(`vitest.config.ts`), e2e 3초. 재시도 0. 넘으면 한도를 올리지 않고 원인을 줄인다
- 고정 대기 금지(`sleep`·`waitForTimeout`). 사건을 기다린다
- 시각은 `Clock`(서버)·`now`/`after`(확장)를 가짜로 넣어 당긴다. e2e 의 서버는 `server.expireRequests()`(`e2e/server-control.ts`)
- 확장 시험은 Playwright 의 Chromium(`pnpm exec playwright install chromium`). 지문은 CDP 가상 인증기(`e2e/fixtures.ts` 의 `authenticator`·`hasPrf`)
- `protocol/test/vectors.json` 은 시험 전용 고정 벡터. 직렬화를 바꾸면 `v` 를 올린다

## 지킬 것
- 입력값·암호문·토큰을 DB 와 로그에 쓰지 않는다. 상태 까닭은 `StatusReason` 부호만
- 상대의 공개 키는 고정해 둔 것만 믿는다. 서버가 실행 중에 주는 키는 확인 번호로 맞췄거나 고정한 휴대폰이 보증(`voucher`)한 것만 고정한다
- 화면에 자기 설명 문구를 넣지 않는다. 문서의 그림은 Mermaid. 화면·알림의 글은 `protocol/src/texts/` 에만, 서버 로그·오류·MCP 는 영어
- `https` 가 아니거나 IP 인 주소에는 넣지 않는다(`protocol/src/domain.ts`). `localhost` 는 확장 설정의 「개발 설정」(`developer`, 서버 주소와 같은 것, 기본 꺼짐)에서만

## 공개 저장소
- 실제 도메인·호스트·IP·토큰·내부 저장소와 서버 이름·사람 이름을 코드·커밋·문서에 쓰지 않는다. 예시는 `example.com`
