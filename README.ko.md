# passknock

[English](README.md) · 한국어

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
| | 서버를 AI 가 도는 PC 에 둘 때: 그 PC 의 셸이나 Docker 를 다룰 수 있는 AI 가 서버가 내주는 휴대폰 화면을 바꿔 승인하는 순간의 값을 봄. 저장값을 여는 개인키도 그때 드러나 저장한 사이트 모두에 해당한다. 걱정되면 서버를 다른 기계에 둔다 |
| | OIDC 가 없을 때: 서버의 Docker 나 로그를 다룰 수 있는 AI 가 설치 코드로 자기 기기를 등록해 토큰을 만들고 주인의 기기를 폐기함. 확장은 고정하지 않은 휴대폰의 답을 받지 않으므로 이것만으로 로그인 값이 새지는 않는다 |

저장값(아이디와 비밀번호)은 휴대폰에만 있고, 그 휴대폰의 공개키로 암호화한다. 여는 개인키는 패스키(지문·Face ID)로만 풀린다. 누르기 전에는 보내지 않는다. 서버와 AI 는 값도 저장 여부도 받지 않는다.

## 준비물

- Docker 와 Docker Compose
- AI 가 브라우저를 쓰는 PC 의 Chrome 116 이상
- 브라우저가 있는 휴대폰

## 서버 띄우기

하나를 고른다.

- [`https` 주소가 있음](#주소가-있음): TLS 를 끝내는 리버스 프록시를 둔 도메인
- [주소가 없음](#주소가-없음tailscale): Tailscale 로 주소를 받는다

## 주소가 있음

```bash
git clone https://github.com/sandcorporation/passknock.git
cd passknock
cp .env.example .env
```

`.env` 의 `PASSKNOCK_PUBLIC_URL` 에 주소(예: `https://passknock.example.com`)를 넣고, 그 주소의 [리버스 프록시](#리버스-프록시)를 8080 포트로 보낸다.

```bash
docker compose up -d --wait
docker compose logs passknock
```

로그에 `Public address:`, 그 주소의 QR, `Install code:` 가 나온다. [첫 휴대폰](#첫-휴대폰)으로 이어 간다.

## 주소가 없음(Tailscale)

[Tailscale Funnel](https://tailscale.com/kb/1223/funnel) 이 서버에 `https` 주소를 준다. 휴대폰에는 Tailscale 앱이 필요 없다. Tailscale 계정과 Docker Compose 2.18.0 이상(`docker compose version`)이 필요하다. 그 아래 버전은 8080 포트를 닫는 설정을 말없이 무시한다.

```bash
git clone https://github.com/sandcorporation/passknock.git
cd passknock
cp .env.example .env
```

`PASSKNOCK_PUBLIC_URL` 은 비워 두고 `.env` 에 한 줄을 더한다. 그러면 모든 `docker compose` 명령이 두 파일을 함께 쓴다. Compose 가 `tailscale/serve.json` 을 읽으므로 받은 폴더를 그대로 둔다.

리눅스·맥:

```ini
COMPOSE_FILE=docker-compose.yml:docker-compose.tailscale.yml
```

윈도우:

```ini
COMPOSE_FILE=docker-compose.yml;docker-compose.tailscale.yml
```

```bash
docker compose up -d --wait
docker compose logs -f passknock
```

1. `Log in to Tailscale to get an address:` 줄의 링크를 열어 로그인한다.
2. `Waiting for Tailscale: turn on` 이 나오면 거기 적힌 화면을 열어 켠다.
3. `Public address:`, QR, `Install code:` 가 나온다. 주소가 DNS 에 오르기까지 최대 10분 걸린다. 처음 열 때는 인증서를 받느라 20초쯤 걸릴 수 있다.
4. Tailscale 관리 콘솔의 Machines 에서 `passknock` 의 Disable key expiry 를 고른다. 그러지 않으면 180일 뒤 키가 만료돼 주소가 끊긴다.

키가 만료됐으면 아래 명령이 내는 링크로 다시 로그인하고 서버를 다시 띄운다. 실행 중에 만료되면 서버는 알리지 않는다.

```bash
docker compose exec tailscale tailscale up --force-reauth --accept-dns=false --hostname=passknock
docker compose restart passknock
```

## 첫 휴대폰

iPhone·iPad 는 먼저 공개 주소를 홈 화면에 추가하고 그 앱에서 진행한다. 알림은 그 앱에서만 온다.

1. 휴대폰에서 공개 주소를 열거나 로그의 QR 을 읽는다.
2. 설치 코드를 넣고 「등록」한다. [OIDC](#oidc) 를 쓰면 먼저 「로그인」한다.
3. 「설정」 → 「알림 켜기」 → 「시험 알림」.

OIDC 가 없으면 1분에 5번을 넘는 틀린 코드는 잠시 거절하고, 맞는 코드는 언제나 받는다. OIDC 를 쓰면 다섯 번 틀린 코드는 막혀 [새 코드](#모든-휴대폰을-잃었을-때)를 내야 한다.

## 크롬 확장

1. [크롬 웹 스토어](https://chromewebstore.google.com/detail/passknock/liakboinglblimaeiiejgplgmkbfpajo) 에서 passknock 을 추가한다. AI 가 쓰는 것과 같은 크롬 프로필이어야 로그인이 이어진다.
2. 확장 아이콘을 눌러 설정을 열고, 서버 주소를 넣고 「페어링」한다. 서버가 `localhost` 일 때만 「개발 설정」을 켠다.
3. 휴대폰에서 「번호 확인」을 누른다. 두 화면의 번호가 같으면 PC 에서 「같음」, 휴대폰에서 「승인」.

스토어를 쓸 수 없으면 [passknock-extension.zip](https://github.com/sandcorporation/passknock/releases/latest/download/passknock-extension.zip) 을 계속 둘 폴더에 풀고 `chrome://extensions` 에서 「개발자 모드」를 켜 「압축해제된 확장 프로그램을 로드합니다」로 그 폴더를 고른다.

스토어의 확장은 zip 의 것과 id 가 달라, zip 에서 옮기면 다시 페어링한다. 옮긴 뒤에는 옛 확장을 지운다. [개인정보](docs/store/privacy.md).

## 에이전트

휴대폰의 「토큰」에서 에이전트 이름을 넣고 「만들기」. 토큰은 그때 한 번만 보인다.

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

휴대폰 웹, 알림, 확장 설정 화면은 브라우저 언어가 한국어면 한국어, 그 밖은 영어로 보인다.

## 기기와 토큰

- 휴대폰의 「기기」·「토큰」에서 「폐기」한다. 「기록」에는 사이트와 결과만 남는다.
- 휴대폰을 더할 때는 새 휴대폰에서 공개 주소를 열어 「다른 휴대폰에 연결」을 누르고, 등록된 휴대폰에서 「번호 확인」 → 「승인」.

## 모든 휴대폰을 잃었을 때

1. 서버에서 새 설치 코드를 낸다.

   ```bash
   docker compose exec passknock passknock install-code
   ```

2. 새 휴대폰을 그 코드로 등록한다. [OIDC](#oidc) 를 쓰면 먼저 「로그인」한다.
3. 「기기」에서 잃은 휴대폰을 폐기한다.
4. PC 의 확장 설정에서 「다시 페어링」한다.

## 공개 주소 바꾸기

휴대폰, 확장, 저장값은 등록한 때의 주소에 묶인다. 등록된 기기가 있는데 주소가 바뀌면 서버는 그대로 뜨고, 로그에 `WARNING: the public address changed` 와 앞 주소, 새 주소가 나온다.

- 쓰던 기기를 그대로 쓰려면 앞 주소로 되돌린다. 다시 페어링하거나 저장할 것이 없다.
- 새 주소로 옮기려면 `docker compose exec passknock passknock install-code` 로 설치 코드를 내 그 주소에서 휴대폰을 등록하고, 확장을 다시 페어링하고, 에이전트에 새 MCP 주소를 넣는다.

## 업데이트와 백업

```bash
git pull
docker compose pull
docker compose up -d --wait
```

자동 갱신을 켰고 `git pull` 로 `auto-update/` 가 바뀌었으면 `docker compose restart updater` 도 친다. compose 설정이 그대로면 `docker compose up` 은 `updater` 를 다시 띄우지 않아 바뀌기 전의 스크립트가 계속 돈다.

서버를 먼저 올린다. 서버가 확장보다 오래돼 맞출 수 없으면 확장 설정과 AI 가 받는 상태(`server_outdated`)에 나온다. 스토어의 확장은 크롬이 스스로 갱신한다. zip 으로 깔았으면 서버를 올린 뒤 새 zip 을 같은 폴더에 풀고 `chrome://extensions` 에서 새로고침한다.

DB 와 알림 키는 Compose 볼륨 `data`(`/data`)에 있다. Tailscale 로그인은 볼륨 `tailscale-state` 에 있다.

### 자동 갱신

`docker-compose.auto-update.yml` 을 겹치면 `updater` 서비스가 5분마다 이미지를 당기고, 새 것이 있으면 `passknock` 서비스를 바꾼다. 도는 플랫폼의 이미지 내용으로 견주므로 다이제스트만 새로 올라온 이미지는 새 것이 아니다. 열린 로그인 요청이 있는 동안에는 기다린다. 바뀌는 것은 이미지뿐이고 compose 파일의 변경은 여전히 `git pull` 로 받는다. `PASSKNOCK_IMAGE` 를 커밋 해시 태그나 다이제스트로 고정하면 이미지가 바뀌지 않아 갱신되지 않는다. `PASSKNOCK_IMAGE` 를 비우거나 `latest` 태그로 둔다.

켜려면 `.env` 의 `COMPOSE_FILE` 에 그 파일을 더한다. Tailscale 을 쓰면 이미 있는 줄 끝에 붙인다.

Linux·macOS:

```ini
COMPOSE_FILE=docker-compose.yml:docker-compose.auto-update.yml
```

Windows:

```ini
COMPOSE_FILE=docker-compose.yml;docker-compose.auto-update.yml
```

그다음 위의 세 명령을 친다. 자동 갱신이 없던 옛 판의 서버는 바꿔도 되는지 물을 수 없어 이번 한 번은 손으로 올려야 한다. 설정값은 `.env` 에 둔다. 셸에만 넣은 값은 `updater` 가 서버를 바꿀 때 빠진다.

```bash
docker compose logs -f updater
```

서버를 바꾸지 못하면 같은 이미지는 10분 뒤에(`PASSKNOCK_UPDATE_INTERVAL` 이 5분보다 길면 두 주기 뒤에) 다시 해 보고, 그 뒤로는 간격을 두 배씩 하루까지 늘린다. 다른 이미지는 바로 해 본다. `docker compose restart updater` 를 치면 바로 다시 해 본다.

끄려면 `COMPOSE_FILE` 에서 그 파일을 빼고 친다.

```bash
docker compose up -d --wait --remove-orphans
```

> [!WARNING]
> `updater` 는 도커 소켓(`/var/run/docker.sock`)을 쓴다. 호스트 관리자 권한과 같다. 그 컨테이너나 이 폴더의 파일을 다룰 수 있으면 호스트를 다룰 수 있다. `PASSKNOCK_IMAGE` 의 태그로 올라온 이미지는 묻지 않고 띄운다. 네트워크가 없고 포트를 열지 않는다.

## OIDC

선택 사항이다. OIDC 를 쓰면 휴대폰을 등록할 때 설치 코드에 더해 허용한 사용자의 로그인이 필요하다. 제공자에 client secret 이 있는 웹 클라이언트를 만든다.

| 항목 | 값 |
|---|---|
| redirect URI | `https://passknock.example.com/auth/callback` |
| scope | `openid email` |
| ID 토큰 서명 | RS256, ES256, EdDSA |

`.env` 에 `PASSKNOCK_OIDC_ISSUER`, `PASSKNOCK_OIDC_CLIENT_ID`, `PASSKNOCK_OIDC_CLIENT_SECRET`, `PASSKNOCK_ALLOWED_USERS` 넷을 넣고 `docker compose up -d --wait` 한다. 넷을 모두 비우면 OIDC 없이 뜬다. 일부만 넣으면 서버가 시작하지 않는다.

## 리버스 프록시

공개 주소 전체를 `PASSKNOCK_HOST_PORT` 로 보낸다. 웹소켓 업그레이드(`/extension`)를 넘기고, 응답을 60초 넘게 기다려야 한다.

## 환경변수

| 이름 | 값 |
|---|---|
| `PASSKNOCK_PUBLIC_URL` | 휴대폰과 확장이 접속하는 주소. 예: `https://passknock.example.com`. Tailscale 을 쓰면 비운다 |
| `PASSKNOCK_OIDC_ISSUER` | 제공자의 issuer 주소(`https`) |
| `PASSKNOCK_OIDC_CLIENT_ID` | client id |
| `PASSKNOCK_OIDC_CLIENT_SECRET` | client secret |
| `PASSKNOCK_ALLOWED_USERS` | 허용할 사용자. 쉼표로 여럿. `@` 가 있으면 확인된 이메일, 없으면 `sub` |
| `PASSKNOCK_TAILSCALE_SOCKET` | `PASSKNOCK_PUBLIC_URL` 이 비면 주소를 읽는 Tailscale 소켓. `docker-compose.tailscale.yml` 이 정한다 |
| `PASSKNOCK_HOST_PORT` | 서버가 여는 포트. 비우면 8080 |
| `PASSKNOCK_IMAGE` | 쓸 이미지. 비우면 `ghcr.io/sandcorporation/passknock:latest` |
| `PASSKNOCK_UPDATE_INTERVAL` | `updater` 가 새 이미지를 확인하는 간격(초). 비우면 300 |
| `PASSKNOCK_DB` | DB 파일. 이미지에서는 `/data/passknock.db` |
| `PASSKNOCK_PORT` | 서버 프로세스의 포트. 이미지에서는 8080 |

## 알려진 한계

- 서버가 내주는 휴대폰 웹을 바꿔치기할 수 있는 사람은 승인하는 순간의 값을 볼 수 있다. 직접 입력할 때와 같다.
- 휴대폰을 바꾸거나 브라우저 데이터를 지우면 다시 입력해야 한다.
- 스스로 다시 열리지 않는 앞 판의 휴대폰 화면을 켜 둔 채 서버를 올리면, 그 화면이 다시 묻는 요청에서 멈출 수 있다. 닫았다 열면 이어진다.
- `submitted` 는 로그인 성공을 뜻하지 않아, 사이트가 알아볼 수 없게 거절하면 틀린 값이 저장될 수 있다. 「직접 입력」으로 바꾼다.
- 사이트가 아이디를 기억해 비밀번호만 물었고 저장된 값도 없으면 저장하지 않는다.
- 거절한 호스트의 10분 쉬기와 시간당 건수는 서버를 다시 띄우면 처음부터 센다.
- 자동 갱신은 로그인 요청만 기다린다. 하던 휴대폰·확장 페어링은 끊기니 다시 한다.
- 자동 갱신에는 되돌리기가 없다. 새 서버가 뜨지 않거나 답하지 않으면 `updater` 는 그대로 두니 손으로 올린다.
- containerd 이미지 저장소에서 호스트의 Docker Compose(`docker compose version`)가 5.7 보다 낮으면, `updater` 가 서버를 바꾼 뒤 처음 치는 `docker compose up` 이 서버를 한 번 더 다시 띄울 수 있다. 그때 열린 로그인 요청은 끊긴다.
- 알림은 서버가 푸시 서비스로 직접 나갈 수 있어야 간다. HTTP 프록시는 거치지 않는다.
- 캡차, 패스키, 다른 출처의 iframe 안 로그인, `sessionStorage` 에만 세션을 두는 사이트는 되지 않는다.

## 라이선스

[Apache-2.0](LICENSE)
