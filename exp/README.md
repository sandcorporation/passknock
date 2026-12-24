# 전용 탭 로그인 시험

확장이 AI 탭 그룹 밖의 탭에서 로그인하고 닫는 방식의 시제품. 입력값은 확장에 고정한 가짜 표식 값이다.

| 폴더 | 내용 |
|---|---|
| `extension/` | MV3 확장 |
| `site/` | 로컬 시험 사이트: `/a/` 한 화면, `/b/` 아이디 → 비밀번호 → 6칸 인증번호, `/c/` SPA, `/d/` SPA + sessionStorage 세션 |
| `test/` | `local.mjs` 로컬 사이트 자동 확인, `public.mjs` 공개 로그인 화면 점검(제출 없음) |

```sh
cd exp
npm install
npx playwright install chromium
npm run test:local
npm run test:public
```

## Claude in Chrome 이 전용 탭을 보는가

### 준비

1. 시험 사이트: `node exp/site/server.mjs` (의존성 없음, `http://127.0.0.1:8787`)
2. Claude in Chrome 이 연결된 크롬에서 `chrome://extensions` → 개발자 모드 → 「압축해제된 확장 프로그램 로드」 → 저장소의 `exp/extension`
3. AI 세션에서 `tabs_context_mcp`(`createIfEmpty: true`) 후 `navigate` 로 `http://127.0.0.1:8787/a/`. 로그인 화면이 보여야 한다.

### 실행

4. 사람이 확장 아이콘을 눌러 팝업에서 주소 `http://127.0.0.1:8787/a/`, 「전용 탭 60초 열어 두기」 체크, 열 곳 「새 탭」, 「로그인」
5. 팝업에 결과(`ok`, `tabId`, `groupId`)가 뜨면 60초 안에 AI 에게 아래를 시킨다. 팝업이 닫혔으면 다시 열면 보인다.

| 도구 호출 | 전용 탭 방식이 되는 결과 |
|---|---|
| `tabs_context_mcp` | AI 가 연 탭만 나오고 전용 탭은 없다 |
| `computer`(screenshot), `tabId` = 팝업의 값 | 그룹에 없는 탭이라는 오류 |
| `javascript_tool`, 같은 `tabId`, `document.title` | 같은 오류 |
| `read_network_requests`, 같은 `tabId` | 같은 오류 |

6. 60초 뒤 전용 탭이 닫히면 AI 탭을 새로고침한다. 「로그인됨」이 보여야 한다.
7. 서버를 다시 띄워(세션 초기화) 열 곳 「팝업 창」으로 4~6 을 반복한다.
8. 끝나면 확장을 제거하고 서버를 끈다.

「기대 결과」는 도구 설명에 근거한 예상이며 아직 실제 크롬에서 확인하지 않았다. 하나라도 전용 탭의 내용이 보이면 전용 탭 방식은 성립하지 않는다.

## 자동 확인 결과 (Playwright Chromium 161, 임시 프로필)

| 사이트 | 입력·클릭 | 닫은 뒤 새로고침 | 원래 탭에서 엿보기(전용 탭) | 같은 탭에 직접 입력 시 |
|---|---|---|---|---|
| `/a/` 한 화면 | 됨 | 로그인됨 | 없음 | input·polling 에 잡힘 |
| `/b/` 여러 화면 + 인증번호 | 됨 | 로그인됨 | 없음 | input·polling 에 잡힘 |
| `/c/` SPA | 됨 | 로그인됨 | 없음 | input·polling·fetch 에 잡힘 |
| `/d/` sessionStorage | 됨 | **로그인 안 됨** | 없음 | input·polling·fetch 에 잡힘 |

「새 탭」과 「팝업 창」 모두 같고, 전용 탭은 원래 탭의 그룹 밖이며 `window.opener` 가 없다.

### 같은 출처의 서비스 워커

원래 탭의 스크립트가 `/sw.js` 를 미리 등록한 경우. 공격자가 그 출처에 스크립트 파일을 둘 수 있어야 한다(`blob:`·`data:` 주소 등록은 거부됨).

| 전용 탭을 열기 전 대응 | 전용 탭의 POST 본문 |
|---|---|
| 없음 | 네 사이트 모두 가로챔 |
| `browsingData.remove` 로 서비스 워커 삭제 | 못 가로챔 |
| 삭제, 공격 스크립트가 계속 재등록 | 가로챔 (두 번 실행의 8건 중 7건) |
| `chrome.debugger` + `Network.setBypassServiceWorker`, 재등록 중 | 못 가로챔 |

### 공개 로그인 화면 (headed, 제출 없음)

| 사이트 | 새 탭에서 열림 | 찾은 칸 | 단추 |
|---|---|---|---|
| 네이버 | 200 | 아이디, 비밀번호 | 로그인 |
| 카카오 | 200 | 아이디, 비밀번호 | 로그인 |
| GitHub | 200 | 아이디, 비밀번호 | Sign in |
| 구글 | 200 | 아이디(첫 화면) | 다음 |
| 쿠팡 | **403 Access Denied** | 없음 | 없음 |

카카오는 `continue` 인자 없는 `/login` 이 400 오류 화면이라 인자를 붙인 주소를 쓴다.
