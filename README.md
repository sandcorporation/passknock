# passknock

AI 에이전트가 로그인에서 막혔을 때 휴대폰으로 입력하거나 지문으로 승인해 이어 주는 셀프 호스팅 서비스

```mermaid
sequenceDiagram
  participant A as AI 에이전트
  participant S as passknock 서버
  participant E as 크롬 확장
  participant P as 휴대폰
  A->>S: request_login(url)
  S->>E: 요청
  E->>E: 전용 탭 열기
  S->>P: 알림 「로그인 요청」
  P->>S: 암호화한 입력 또는 저장값
  S->>E: 전달
  E->>E: 입력, 제출, 탭 닫기
  A->>S: wait_login(id)
  S-->>A: 상태
```

## 보장 범위

기준: 사용자가 AI가 연 브라우저에 직접 로그인할 때보다 약하지 않다.

| 막는 것 | 막지 못하는 것 |
|---|---|
| AI의 대화와 MCP 결과에 값이 실림 | PC의 파일·셸이나 크롬 전체를 조종하는 AI가 확장을 뜯어봄 |
| AI 탭에 심은 스크립트가 값을 읽음 | 같은 출처에 악성 서비스 워커 파일이 이미 올라간 사이트 |
| 서버의 DB·로그가 유출돼 값이 나옴 | 서버가 장악돼 휴대폰 입력 화면의 코드가 바뀜 |
| 요청 뒤 바뀐 문서에 값이 들어감 | 사용자가 가짜 주소를 보고도 입력함 |
| 휴대폰 저장소를 읽어 저장값이 나옴 | 서버가 내주는 휴대폰 웹을 바꿔치기해 승인하는 순간의 값을 봄 |

저장값(아이디와 비밀번호)은 휴대폰에만 있고, 그 휴대폰의 공개키로 암호화한다. 여는 개인키는 패스키(지문·Face ID)로만 풀린다. 누르기 전에는 보내지 않는다. 서버와 AI 는 값도 저장 여부도 받지 않는다.

## 준비물

- Docker 와 Docker Compose 가 있는 서버
- 그 서버로 가는 `https` 주소와 TLS 를 끝내는 리버스 프록시
- OIDC 제공자에 만든 클라이언트
- AI 가 브라우저를 쓰는 PC 의 Chrome 116 이상
- 휴대폰의 브라우저

## 1. OIDC 클라이언트

제공자에 client secret 이 있는 웹 클라이언트를 만든다.

| 항목 | 값 |
|---|---|
| redirect URI | `https://passknock.example.com/auth/callback` |
| scope | `openid email` |
| ID 토큰 서명 | RS256, ES256, EdDSA |

## 2. 서버

```bash
git clone https://github.com/sandcorporation/passknock.git
cd passknock
cp .env.example .env
```

`.env` 를 채우고 띄운다.

```bash
docker compose up -d --wait
docker compose logs passknock | grep 'Install code' | tail -n 1
```

리버스 프록시는 공개 주소 전체를 `PASSKNOCK_HOST_PORT` 로 보낸다. 웹소켓 업그레이드(`/extension`)를 넘기고, 응답을 60초 넘게 기다려야 한다.

### 환경변수

| 이름 | 값 |
|---|---|
| `PASSKNOCK_PUBLIC_URL` | 휴대폰과 확장이 접속하는 주소. 예: `https://passknock.example.com` |
| `PASSKNOCK_OIDC_ISSUER` | 제공자의 issuer 주소(`https`) |
| `PASSKNOCK_OIDC_CLIENT_ID` | client id |
| `PASSKNOCK_OIDC_CLIENT_SECRET` | client secret |
| `PASSKNOCK_ALLOWED_USERS` | 허용할 사용자. 쉼표로 여럿. `@` 가 있으면 확인된 이메일, 없으면 `sub` |
| `PASSKNOCK_TAILSCALE_SOCKET` | `PASSKNOCK_PUBLIC_URL` 이 비면 주소를 읽는 Tailscale 소켓. `docker-compose.tailscale.yml` 이 정한다 |
| `PASSKNOCK_HOST_PORT` | 서버가 여는 포트. 비우면 8080 |
| `PASSKNOCK_IMAGE` | 쓸 이미지. 비우면 `ghcr.io/sandcorporation/passknock:latest` |
| `PASSKNOCK_DB` | DB 파일. 이미지에서는 `/data/passknock.db` |
| `PASSKNOCK_PORT` | 서버 프로세스의 포트. 이미지에서는 8080 |

## 3. 첫 휴대폰

iPhone·iPad 는 먼저 공개 주소를 홈 화면에 추가하고 그 앱에서 진행한다. 알림은 그 앱에서만 온다.

1. 휴대폰 브라우저에서 공개 주소를 열고 「로그인」한다.
2. 설치 코드를 넣고 「등록」한다. 다섯 번 틀리면 [새 코드](#모든-휴대폰을-잃었을-때)를 내야 한다.
3. 「설정」 → 「알림 켜기」 → 「시험 알림」.

## 4. 크롬 확장

1. [passknock-extension.zip](https://github.com/sandcorporation/passknock/releases/latest/download/passknock-extension.zip) 을 받아 계속 둘 폴더에 푼다.
2. `chrome://extensions` 에서 「개발자 모드」를 켜고 「압축해제된 확장 프로그램을 로드합니다」로 그 폴더를 고른다. AI 가 쓰는 것과 같은 크롬 프로필이어야 로그인이 이어진다.
3. 확장 아이콘을 눌러 설정을 열고, 서버 주소를 넣고 「페어링」한다. 서버가 `localhost` 일 때만 「개발 설정」을 켠다.
4. 휴대폰 웹에서 「번호 확인」을 누른다. 두 화면의 번호가 같으면 PC 에서 「같음」, 휴대폰에서 「승인」.

## 5. 에이전트

휴대폰 웹의 「토큰」에서 에이전트 이름을 넣고 「만들기」. 토큰은 그때 한 번만 보인다.

MCP 는 Streamable HTTP 이고 주소는 `<공개 주소>/mcp`, 헤더는 `Authorization: Bearer <토큰>` 이다.

```bash
claude mcp add --transport http passknock https://passknock.example.com/mcp --header "Authorization: Bearer <토큰>"
```

```json
{
  "mcpServers": {
    "passknock": {
      "type": "http",
      "url": "https://passknock.example.com/mcp",
      "headers": { "Authorization": "Bearer <토큰>" }
    }
  }
}
```

| 도구 | |
|---|---|
| `request_login(url, pc?)` | 요청 id 를 준다. `pc` 는 확장이 여럿일 때 휴대폰 「기기」 탭의 확장 id |
| `wait_login(id)` | 최대 50초 기다려 상태를 준다 |
| `cancel_login(id)` | 요청을 거둔다 |

`submitted` 는 로그인 성공이 아니다. AI 가 자기 탭을 새로고침해 확인한다.

## 쓰기

1. AI 에게 로그인할 주소를 주고 passknock 으로 로그인하라고 한다.
2. 알림을 누르거나 휴대폰 웹을 연다. 크게 보이는 도메인이 맞는지 본다. 처음 보는 사이트는 「주소 확인」을 누른다.
3. 아이디·비밀번호를 넣고 「로그인」. 「이 휴대폰에 저장」이 켜져 있으면 로그인이 된 뒤 저장한다. 처음 저장할 때만 패스키를 만들며 지문을 묻는다. 다음부터는 「저장된 계정으로 로그인」과 지문으로 끝난다. 사이트가 인증번호를 물으면 같은 화면에서 이어 넣는다. 사이트가 거절하면 두 번까지 다시 넣는다.
4. 입력하지 않으려면 「거절」(그 호스트는 10분 동안 다시 묻지 않는다), PC 에서 직접 로그인했으면 「닫기」.

요청은 한 번에 하나, 10분 뒤 만료, 시간당 10건까지다.

저장은 패스키의 PRF 확장을 쓸 수 있는 휴대폰에서만 된다. 처음 저장할 때 지문을 취소했거나 저장하지 못하면 끝 화면에 「이 휴대폰에는 저장되지 않음」이 보인다. 저장한 사이트는 「설정」에서 「지우기」·「모두 지우기」로 지운다. 휴대폰의 패스키를 지워 풀 수 없게 됐을 때도 「모두 지우기」를 누른다. 휴대폰의 등록이 풀리면 저장값은 지워진다.

## 기기와 토큰

- 휴대폰 웹의 「기기」·「토큰」에서 「폐기」한다. 「기록」에는 사이트와 결과만 남는다.
- 휴대폰을 더할 때는 새 휴대폰에서 공개 주소를 열어 「다른 휴대폰에 연결」을 누르고, 등록된 휴대폰에서 「번호 확인」 → 「승인」.

## 모든 휴대폰을 잃었을 때

1. 서버에서 새 설치 코드를 낸다.

   ```bash
   docker compose exec passknock passknock install-code
   ```

2. 새 휴대폰에서 「로그인」하고 그 코드로 등록한다.
3. 「기기」에서 잃은 휴대폰을 폐기한다.
4. PC 의 확장 설정에서 「다시 페어링」한다.

## 업데이트와 백업

```bash
git pull
docker compose pull
docker compose up -d --wait
```

서버를 먼저 올리고 확장을 나중에 올린다. 서버가 확장보다 오래돼 맞출 수 없으면 확장 설정과 AI 가 받는 상태(`server_outdated`)에 나온다. 확장은 새 zip 을 같은 폴더에 풀고 `chrome://extensions` 에서 새로고침한다.

DB 와 알림 키는 Compose 볼륨 `data`(`/data`)에 있다.

## 알려진 한계

- 서버가 내주는 휴대폰 웹을 바꿔치기할 수 있는 사람은 승인하는 순간의 값을 볼 수 있다. 직접 입력할 때와 같다.
- 휴대폰을 바꾸거나 브라우저 데이터를 지우면 다시 입력해야 한다.
- 스스로 다시 열리지 않는 앞 판의 휴대폰 화면을 켜 둔 채 서버를 올리면, 그 화면이 다시 묻는 요청에서 멈출 수 있다. 닫았다 열면 이어진다.
- `submitted` 는 로그인 성공을 뜻하지 않아, 사이트가 알아볼 수 없게 거절하면 틀린 값이 저장될 수 있다. 「직접 입력」으로 바꾼다.
- 사이트가 아이디를 기억해 비밀번호만 물었고 저장된 값도 없으면 저장하지 않는다.
- 거절한 호스트의 10분 쉬기와 시간당 건수는 서버를 다시 띄우면 처음부터 센다.
- 알림은 서버가 푸시 서비스로 직접 나갈 수 있어야 간다. HTTP 프록시는 거치지 않는다.
- 캡차, 패스키, 다른 출처의 iframe 안 로그인, `sessionStorage` 에만 세션을 두는 사이트는 되지 않는다.

## 라이선스

[Apache-2.0](LICENSE)
