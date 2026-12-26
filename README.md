# passknock

English · [한국어](README.ko.md)

A self-hosted service that gets your AI agent past a login: you type it on your phone, or approve it with your fingerprint or Face ID.

```mermaid
sequenceDiagram
  participant A as AI agent
  participant S as passknock server
  participant E as Chrome extension
  participant P as Phone
  A->>S: request_login(url)
  S->>E: request
  E->>E: open a dedicated tab
  S->>P: notification "Login request"
  P->>S: encrypted input or saved value
  S->>E: forward
  E->>E: type, submit, close the tab
  A->>S: wait_login(id)
  S-->>A: status
```

## What it protects

The bar: no weaker than logging in yourself in a browser your AI opened.

| Protected against | Not protected against |
|---|---|
| Values showing up in the AI's conversation and MCP results | An AI that controls the PC's files and shell, or all of Chrome, taking the extension apart |
| A script planted in the AI's tab reading the values | A site that already has a malicious service worker file on the same origin |
| Values leaking from the server's database or logs | A compromised server changing the code of the phone's input screen |
| Values going into a document that changed after the request | You typing into an address you saw was fake |
| Saved values being read out of the phone's storage | A swapped phone web app, served by the server, seeing the value at the moment you approve |
| | With the server on the PC the AI runs on: an AI that can use that PC's shell or Docker changing the phone screen the server serves, and seeing the value at the moment you approve. The private key that opens saved values is exposed then too, which covers every saved site. If that worries you, run the server on another machine |
| | Without OIDC: an AI that can use the server's Docker or logs registering its own device with an install code, creating tokens and revoking your devices. The extension refuses answers from a phone it has not pinned, so this alone does not leak login values |

Saved values (username and password) exist only on your phone, encrypted with that phone's public key. The private key that opens them unlocks only with a passkey (fingerprint or Face ID). Nothing is sent until you tap. Neither the server nor the AI receives the values, or whether anything is saved.

## Requirements

- Docker with Docker Compose
- Chrome 116 or later on the PC where your AI agent uses the browser
- A phone with a browser

## Set up the server

Pick one:

- [You have an `https` address](#with-an-https-address): a domain whose reverse proxy ends TLS
- [You have no address](#without-an-address-tailscale): Tailscale gives you one

## With an `https` address

```bash
git clone https://github.com/sandcorporation/passknock.git
cd passknock
cp .env.example .env
```

Set `PASSKNOCK_PUBLIC_URL` in `.env` to your address, such as `https://passknock.example.com`, and point your [reverse proxy](#reverse-proxy) for it at port 8080.

```bash
docker compose up -d --wait
docker compose logs passknock
```

The log shows `Public address:`, a QR code of that address and `Install code:`. Continue with [First phone](#first-phone).

## Without an address (Tailscale)

[Tailscale Funnel](https://tailscale.com/kb/1223/funnel) gives the server an `https` address. The phone does not need the Tailscale app. You need a Tailscale account and Docker Compose 2.18.0 or later (`docker compose version`). Older versions silently ignore the setting that closes port 8080.

```bash
git clone https://github.com/sandcorporation/passknock.git
cd passknock
cp .env.example .env
```

Leave `PASSKNOCK_PUBLIC_URL` empty and add one line to `.env`, so every `docker compose` command uses both files. Keep the cloned folder: Compose reads `tailscale/serve.json` from it.

Linux and macOS:

```ini
COMPOSE_FILE=docker-compose.yml:docker-compose.tailscale.yml
```

Windows:

```ini
COMPOSE_FILE=docker-compose.yml;docker-compose.tailscale.yml
```

```bash
docker compose up -d --wait
docker compose logs -f passknock
```

1. Open the link on the `Log in to Tailscale to get an address:` line and sign in.
2. If `Waiting for Tailscale: turn on` appears, open the page it names and turn that on.
3. `Public address:`, a QR code and `Install code:` appear. The address can take up to 10 minutes to show up in DNS. Opening it for the first time can take about 20 seconds while the certificate is issued.
4. In the Tailscale admin console, under Machines, choose Disable key expiry for `passknock`. Otherwise the key expires after 180 days and the address stops working.

If the key has expired, sign in again with the link this prints, then restart the server. The server does not tell you when the key expires while it is running.

```bash
docker compose exec tailscale tailscale up --force-reauth --accept-dns=false --hostname=passknock
docker compose restart passknock
```

## First phone

On iPhone and iPad, first add the public address to the Home Screen and do the rest in that app. Notifications arrive only there.

1. Open the public address on your phone, or scan the QR code in the log.
2. Enter the install code and tap "Register". With [OIDC](#oidc), tap "Log in" first.
3. "Settings" → "Turn on notifications" → "Test notification".

Without OIDC, more than 5 wrong codes in a minute are refused for a while, and the right code is always accepted. With OIDC, five wrong codes block the code and you need a [new one](#when-every-phone-is-lost).

## Chrome extension

1. Add passknock from the [Chrome Web Store](https://chromewebstore.google.com/detail/passknock/liakboinglblimaeiiejgplgmkbfpajo). Use the same Chrome profile your AI uses, so the login carries over.
2. Click the extension icon to open its settings, enter the server address and press "Pair". Turn on "Developer mode" there only for a `localhost` server.
3. On the phone, tap "Check number". If both screens show the same number, press "Match" on the PC and "Approve" on the phone.

If you cannot use the store, unzip [passknock-extension.zip](https://github.com/sandcorporation/passknock/releases/latest/download/passknock-extension.zip) into a folder you will keep, then open `chrome://extensions`, turn on "Developer mode", choose "Load unpacked" and pick that folder.

The store extension has a different id from the zip one, so moving to it from the zip means pairing again. Remove the old extension after you move. [Privacy policy](docs/store/privacy.md).

## Agent

In "Tokens" on the phone, enter an agent name and tap "Create". The token is shown only once.

MCP is Streamable HTTP at `<public address>/mcp`, with the header `Authorization: Bearer <token>`.

```bash
claude mcp add --transport http passknock https://passknock.example.com/mcp --header "Authorization: Bearer <token>"
```

```json
{
  "mcpServers": {
    "passknock": {
      "type": "http",
      "url": "https://passknock.example.com/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

| Tool | |
|---|---|
| `request_login(url, pc?)` | Returns a request id. With several extensions, `pc` is the extension id from the phone's "Devices" tab |
| `wait_login(id)` | Waits up to 50 seconds and returns the status |
| `cancel_login(id)` | Withdraws the request |

`submitted` does not mean the login worked. The AI reloads its own tab to check.

## Use

1. Give your AI the address to log in to and ask it to log in with passknock.
2. Tap the notification or open the phone web app. Check that the large domain is right. For a site you have not used before, tap "Confirm address".
3. Enter the username and password and tap "Log in". With "Save on this phone" on, they are saved once the login went through. A passkey is created, with your fingerprint, only the first time you save. After that "Log in with saved account" and your fingerprint are enough. If the site asks for a verification code, enter it on the same screen. If the site rejects the values, you can try twice more.
4. To not enter anything, tap "Deny" (that host is not asked again for 10 minutes). If you logged in on the PC yourself, tap "Close".

One request at a time, each expires after 10 minutes, up to 10 per hour.

Saving works only on phones that support the passkey PRF extension. If you cancel the fingerprint the first time or saving fails, the last screen says "Not saved on this phone". Remove saved sites in "Settings" with "Delete" or "Delete all". Use "Delete all" also if you removed the phone's passkey and the values can no longer be opened. Saved values are deleted when the phone's registration is removed.

The phone web app, notifications and extension settings are in Korean when the browser language is Korean, and in English otherwise.

## Devices and tokens

- Revoke in "Devices" or "Tokens" on the phone. "History" keeps only the site and the result.
- To add a phone, open the public address on the new phone and tap "Connect to another phone", then on a registered phone tap "Check number" → "Approve".

## When every phone is lost

1. Create a new install code on the server.

   ```bash
   docker compose exec passknock passknock install-code
   ```

2. Register the new phone with that code. With [OIDC](#oidc), tap "Log in" first.
3. Revoke the lost phone in "Devices".
4. Press "Pair again" in the extension settings on the PC.

## Changing the public address

Phones, extensions and saved values are tied to the address they were registered at. If the address changes while devices are registered, the server still starts and the log shows `WARNING: the public address changed` with the previous and new addresses.

- To keep your devices, set the previous address again. Nothing needs to be paired or saved again.
- To move to the new one, create an install code with `docker compose exec passknock passknock install-code`, register the phone there, pair the extension again and give your agent the new MCP address.

## Update and back up

```bash
git pull
docker compose pull
docker compose up -d --wait
```

If automatic updates are on and `git pull` changed `auto-update/`, also run `docker compose restart updater`. When the compose configuration is unchanged, `docker compose up` does not restart `updater`, so the previous script keeps running.

Update the server first. If the server is too old for the extension, the extension settings and the status your AI receives (`server_outdated`) say so. Chrome updates the store extension by itself. If you installed from the zip, after updating the server unzip the new zip into the same folder and reload it in `chrome://extensions`.

The database and notification keys are in the Compose volume `data` (`/data`). The Tailscale login is in the volume `tailscale-state`.

### Automatic updates

With `docker-compose.auto-update.yml`, an `updater` service pulls the image every 5 minutes and replaces the `passknock` service when there is a new one. It compares the contents of the image for your platform, so an image published again with only a new digest is not a new one. It waits while a login request is open. Only the image is updated; changes to the compose files still take `git pull`. An image pinned to a commit hash tag or a digest in `PASSKNOCK_IMAGE` never changes, so it is not updated: leave `PASSKNOCK_IMAGE` empty or use the `latest` tag.

To turn it on, add the file to `COMPOSE_FILE` in `.env`. With Tailscale, append it to the line that is already there.

Linux and macOS:

```ini
COMPOSE_FILE=docker-compose.yml:docker-compose.auto-update.yml
```

Windows:

```ini
COMPOSE_FILE=docker-compose.yml;docker-compose.auto-update.yml
```

Then run the three commands above. A server from before automatic updates cannot be asked whether it may be replaced, so this one update has to be done by hand. Keep settings in `.env`: a value set only in your shell is lost when the updater replaces the server.

```bash
docker compose logs -f updater
```

If replacing the server fails, the updater tries the same image again after 10 minutes (two checks, if `PASSKNOCK_UPDATE_INTERVAL` is longer than 5 minutes) and then doubles the wait each time, up to a day. A different image is tried at once. `docker compose restart updater` tries again right away.

To turn it off, remove the file from `COMPOSE_FILE` and run:

```bash
docker compose up -d --wait --remove-orphans
```

> [!WARNING]
> The updater uses the Docker socket (`/var/run/docker.sock`), which is the same as administrator access to the host. Whoever controls that container, or the files in this folder, controls the host. It also starts whatever image is published under the tag in `PASSKNOCK_IMAGE`, without asking you. It has no network and opens no port.

## OIDC

Optional. With OIDC, registering a phone takes a login by an allowed user as well as the install code. Create a web client with a client secret at your provider.

| Item | Value |
|---|---|
| redirect URI | `https://passknock.example.com/auth/callback` |
| scope | `openid email` |
| ID token signature | RS256, ES256, EdDSA |

Set the four `PASSKNOCK_OIDC_ISSUER`, `PASSKNOCK_OIDC_CLIENT_ID`, `PASSKNOCK_OIDC_CLIENT_SECRET` and `PASSKNOCK_ALLOWED_USERS` in `.env` and run `docker compose up -d --wait`. Leave all four empty to run without OIDC. With only some of them set, the server does not start.

## Reverse proxy

Send the whole public address to `PASSKNOCK_HOST_PORT`. The proxy must pass the WebSocket upgrade (`/extension`) and wait more than 60 seconds for a response.

## Environment variables

| Name | Value |
|---|---|
| `PASSKNOCK_PUBLIC_URL` | The address phones and extensions connect to, such as `https://passknock.example.com`. Empty with Tailscale |
| `PASSKNOCK_OIDC_ISSUER` | The provider's issuer URL (`https`) |
| `PASSKNOCK_OIDC_CLIENT_ID` | client id |
| `PASSKNOCK_OIDC_CLIENT_SECRET` | client secret |
| `PASSKNOCK_ALLOWED_USERS` | Allowed users, comma separated. A value with `@` is a verified email, otherwise a `sub` |
| `PASSKNOCK_TAILSCALE_SOCKET` | The Tailscale socket the address is read from when `PASSKNOCK_PUBLIC_URL` is empty. `docker-compose.tailscale.yml` sets it |
| `PASSKNOCK_HOST_PORT` | The port the server opens. 8080 when empty |
| `PASSKNOCK_IMAGE` | The image to run. `ghcr.io/sandcorporation/passknock:latest` when empty |
| `PASSKNOCK_UPDATE_INTERVAL` | Seconds between the updater's checks. 300 when empty |
| `PASSKNOCK_DB` | Database file. `/data/passknock.db` in the image |
| `PASSKNOCK_PORT` | The server process's port. 8080 in the image |

## Known limits

- Whoever can swap the phone web app the server serves can see the value at the moment you approve, the same as when you type it.
- If you change phones or clear browser data, you have to enter the values again.
- If a phone screen from an older version that does not reload itself stays open while you update the server, it can stall on a request that asks again. Close and reopen it.
- `submitted` does not mean the login worked, so a wrong value can be saved if a site rejects it in a way passknock cannot see. Replace it with "Type it instead".
- Nothing is saved when a site remembered the username, asked only for the password and no value was saved before.
- The 10-minute pause for a denied host and the hourly count start over when the server restarts.
- Automatic updates wait for login requests only. A phone or extension pairing in progress is cut; start it again.
- Automatic updates have no rollback. If the new server does not start or does not answer, the updater leaves it alone: update it by hand.
- With the containerd image store and a Docker Compose older than 5.7 on the host (`docker compose version`), the first `docker compose up` after the updater has replaced the server may recreate it once more. A login request that is open then is lost.
- Notifications need the server to reach the push service directly. It does not go through an HTTP proxy.
- Captchas, passkeys, logins inside a cross-origin iframe and sites that keep the session only in `sessionStorage` do not work.

## License

[Apache-2.0](LICENSE)
