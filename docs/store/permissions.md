# Privacy practices / 개인정보 칸

## English

### Single purpose

Enter a login that the user types on their phone into the login page their AI agent asked to sign in to.

### Permission justifications

### `alarms`

Wakes the service worker every 30 seconds so the connection to the user's server is restored after Chrome stops the worker.

### `scripting`

Injects the packaged `page.js` into the tab the extension opened for a login request, to find the login fields, type the values and press the button.

### `storage`

Keeps the pairing status, the developer setting, and the ids of the tabs opened for login requests so leftover tabs are closed after the service worker restarts.

### `webRequest`

Counts the page loads and fetch requests that start and finish in the login tab, to know when the next screen is ready. Requests are not blocked or changed.

### `<all_urls>`

The AI agent may need to sign in to any site, so the site is not known in advance. The extension opens that site in a new tab, reads its address and login fields, and types into it.

### Remote code

No. All code is inside the package.

### Data usage

- Authentication information: login values the user types on the phone, entered into the login page.
- Web history: the origin of each login page the extension opens for a request, sent to the user's server.
- Website content: which kinds of login fields the page has and where its form posts, sent to the user's server.

Certify all three statements about use, transfer and creditworthiness.

## 한국어

### 단일 용도

사용자가 휴대폰에 입력한 로그인 정보를, AI 에이전트가 로그인해 달라고 한 화면에 넣는다.

### 권한별 까닭

### `alarms`

크롬이 서비스 워커를 끈 뒤에도 사용자의 서버에 다시 연결하도록 30초마다 깨운다.

### `scripting`

로그인 요청으로 연 탭에 묶음 안의 `page.js` 를 넣어 로그인 칸을 찾고, 값을 넣고, 단추를 누른다.

### `storage`

페어링 상태와 개발 설정을 두고, 로그인 요청으로 연 탭의 번호를 적어 서비스 워커가 다시 켜지면 남은 탭을 닫는다.

### `webRequest`

로그인 탭에서 시작하고 끝나는 화면 이동과 fetch 요청을 세어 다음 화면이 준비된 때를 안다. 요청을 막거나 바꾸지 않는다.

### `<all_urls>`

AI 에이전트가 어느 사이트에 로그인할지 미리 알 수 없다. 그 사이트를 새 탭으로 열어 주소와 로그인 칸을 읽고 값을 넣는다.

### 원격 코드

없음. 모든 코드는 묶음 안에 있다.

### 데이터 사용

- 인증 정보: 사용자가 휴대폰에 입력한 로그인 값. 로그인 화면에 넣는다.
- 웹 기록: 요청을 받아 연 로그인 화면의 출처. 사용자의 서버로 보낸다.
- 웹사이트 콘텐츠: 그 화면의 로그인 칸 종류와 폼이 값을 보내는 출처. 사용자의 서버로 보낸다.

사용·이전·신용 평가에 관한 확인 세 가지에 모두 동의한다.
