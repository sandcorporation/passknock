# passknock Chrome extension privacy policy / 개인정보 처리방침

[English](#english) · [한국어](#한국어)

## English

The extension connects to the passknock server whose address you enter when pairing. That server is run by you or by whoever gave you the address. The extension sends nothing to the developers of passknock and has no analytics or advertising.

### Login values

- Your phone encrypts what you type with a key made for that one screen. The ciphertext comes to the extension through your server.
- The extension decrypts it in memory, types it into the login tab and presses the button. The website receives the values as it would if you typed them yourself.
- The extension does not write login values to storage or logs, and does not send them to your server.

### Sent to your server

| When | What |
|---|---|
| Pairing | The extension's public key and device kind, a random number and its hash |
| Connecting and calling | Device id, signatures made with the device key, time and random numbers, ids of the requests in progress, keep-alive messages |
| Each login screen | Request id, the page's origin (scheme, host and port, without path or query), the origin its form posts to, the kinds of fields (username, password, code), Chrome's id of the document, a one-time public key, expiry time, remaining attempts after a rejection, a signature |
| Status changes | Request id, status and a fixed reason code |

Your server keeps device ids and public keys, and a history of finished requests (time, agent name, site host, status). It passes the request status and reason code to your AI agent.

### Received from your server

The address your AI agent asked to sign in to, the encrypted answer from your phone, cancellations, and public keys of your phones signed by a phone you already paired.

### Pages the extension reads

The extension puts its script into the tabs it opened for a login request. There it looks at input fields (type, name, id, placeholder, labels), buttons, frames, signs of a captcha or passkey, the form target and the page address. The page's text is not sent anywhere.

Chrome tells the extension about page loads and requests in all tabs. The extension acts on those of its login tab and ignores the rest; it does not receive their headers or bodies.

### Kept on your computer

- The extension's signing key (the private key cannot be exported), your server address and the public keys of your paired phones
- Pairing status, warnings shown on the settings page and the developer setting
- While in progress: the pairing id and the numbers of the login tabs

Removing the extension from Chrome deletes this data. History on your server stays until you delete the server's data.

### Transfer security

Server addresses and login pages must use `https` (`localhost` only with the developer setting).

### Limited Use

The use of information received from Google APIs will adhere to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements. The data above is used to enter your login into the page you asked for. It is not sold, not used for advertising or creditworthiness, and not read by the developers of passknock.

### Contact

https://github.com/sandcorporation/passknock/issues

## 한국어

확장은 페어링할 때 넣은 주소의 passknock 서버에 연결합니다. 그 서버는 사용자 본인이나 주소를 알려 준 사람이 운영합니다. 확장은 passknock 개발자에게 아무것도 보내지 않으며 분석·광고 도구가 없습니다.

### 로그인 값

- 휴대폰이 입력한 값을 그 화면 하나를 위해 만든 키로 암호화합니다. 암호문은 사용자의 서버를 거쳐 확장에 옵니다.
- 확장은 메모리에서 풀어 로그인 탭에 넣고 단추를 누릅니다. 웹사이트는 직접 입력했을 때처럼 그 값을 받습니다.
- 확장은 로그인 값을 저장소나 로그에 쓰지 않고, 사용자의 서버로 보내지 않습니다.

### 사용자의 서버로 가는 것

| 언제 | 무엇 |
|---|---|
| 페어링 | 확장의 공개 키와 기기 종류, 난수와 그 해시 |
| 연결과 호출 | 기기 id, 기기 키로 만든 서명, 시각과 난수, 진행 중인 요청의 id, 연결 유지 신호 |
| 로그인 화면마다 | 요청 id, 화면의 출처(스킴·호스트·포트. 경로와 질의는 빼고), 폼이 값을 보내는 출처, 칸 종류(아이디·비밀번호·인증번호), 크롬이 붙인 문서 id, 일회용 공개 키, 만료 시각, 거절 뒤 남은 횟수, 서명 |
| 상태가 바뀔 때 | 요청 id, 상태, 정해 둔 까닭 부호 |

사용자의 서버는 기기 id 와 공개 키, 끝난 요청의 기록(시각, 에이전트 이름, 사이트 호스트, 상태)을 둡니다. 요청의 상태와 까닭 부호를 AI 에이전트에게 넘깁니다.

### 사용자의 서버에서 오는 것

AI 에이전트가 로그인하려는 주소, 휴대폰의 암호화된 답, 취소, 이미 페어링한 휴대폰이 서명한 휴대폰 공개 키.

### 확장이 읽는 화면

확장은 로그인 요청으로 연 탭에 자기 스크립트를 넣습니다. 거기서 입력 칸(종류, 이름, id, 안내 글, 라벨), 단추, 프레임, 캡차·패스키의 흔적, 폼이 보내는 곳, 화면 주소를 봅니다. 화면의 글은 어디에도 보내지 않습니다.

크롬은 모든 탭의 화면 이동과 요청을 확장에 알립니다. 확장은 로그인 탭의 것만 쓰고 나머지는 버리며, 요청의 헤더와 본문은 받지 않습니다.

### PC 에 남는 것

- 확장의 서명 키(개인 키는 꺼낼 수 없음), 서버 주소, 페어링한 휴대폰의 공개 키
- 페어링 상태, 설정 화면의 경고, 개발 설정
- 진행 중에만: 페어링 id, 로그인 탭의 번호

크롬에서 확장을 지우면 이 데이터가 지워집니다. 서버의 기록은 서버의 데이터를 지울 때까지 남습니다.

### 전송 보안

서버 주소와 로그인 화면은 `https` 여야 합니다(`localhost` 는 개발 설정에서만).

### 제한적 사용(Limited Use)

The use of information received from Google APIs will adhere to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements. Google API 로 받은 정보의 사용은 제한적 사용 요건을 포함한 Chrome 웹 스토어 사용자 데이터 정책을 따릅니다. 위 데이터는 요청한 화면에 로그인 값을 넣는 데 씁니다. 팔지 않고, 광고나 신용 평가에 쓰지 않으며, passknock 개발자가 읽지 않습니다.

### 문의

https://github.com/sandcorporation/passknock/issues
