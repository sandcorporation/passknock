// 시작 순서: 공개 주소를 정하고(직접 넣었거나 Tailscale 이 알려 준 것), 주소를 알리고, 서버 본체를 붙인다.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { createApp, type App } from './app.ts';
import { systemClock, type Clock } from './clock.ts';
import type { Config } from './config.ts';
import type { Database } from './db.ts';
import { send } from './http.ts';
import { installCodeLine } from './install-code-command.ts';
import { installCodeAtStart } from './install-code.ts';
import { qrLines } from './qr.ts';
import { keyExpiryLine, tailscaleAddress } from './tailscale.ts';

export interface ServeOptions {
  config: Config;
  db: Database;
  log: (line: string) => void;
  clock?: Clock;
}

export interface Serving {
  /** 아직 열지 않은 서버. 부른 쪽이 `listen` 한다. */
  server: Server;
  close: () => Promise<void>;
  /** 열린 로그인 요청이 없으면 참이고 새 요청을 잠시 받지 않는다. 주소를 기다리는 동안에는 요청이 없어 참이다. */
  pause: () => boolean;
}

const NEW_CODE_COMMAND = 'docker compose exec passknock passknock install-code';

/** 주소를 기다리는 동안: `/healthz` 만 200 이고 나머지와 웹소켓은 503 이다. 돌려준 함수가 뗀다. */
function waitingRoom(server: Server): () => void {
  const request = (req: IncomingMessage, res: ServerResponse) => send(res, req.url === '/healthz' ? 200 : 503);
  const upgrade = (_req: IncomingMessage, socket: Duplex) => {
    socket.on('error', () => socket.destroy());
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  };
  server.on('request', request).on('upgrade', upgrade);
  return () => void server.off('request', request).off('upgrade', upgrade);
}

/** 등록된 기기는 등록한 때의 주소에 묶인다. 기록은 기기가 있는 동안 그 주소를 지킨다. */
function rememberAddress(db: Database, url: string, log: (line: string) => void): void {
  const bound = db.publicAddress();
  if (bound === undefined || db.devices().length === 0) return db.putPublicAddress(url);
  if (bound === url) return;
  const rule = '!'.repeat(72);
  log(
    [
      rule,
      'WARNING: the public address changed while devices are registered.',
      `  previous: ${bound}`,
      `  new:      ${url}`,
      'Phones and the extension only work at the address they were registered with.',
      'Go back to the previous address to keep using them, or register them again at the new one.',
      `New install code: ${NEW_CODE_COMMAND}`,
      rule,
    ].join('\n'),
  );
}

export function serve({ config, db, log, clock = systemClock }: ServeOptions): Serving {
  const server = createServer();
  const closing = new AbortController();
  let app: App | undefined;

  /** 주소, QR, 설치 코드는 주소가 정해진 뒤에만 낸다. */
  function open(publicUrl: string, notes: string[] = []): void {
    rememberAddress(db, publicUrl, log);
    for (const line of [`Public address: ${publicUrl}`, ...qrLines(publicUrl), ...notes]) log(line);
    app = createApp({ server, db, publicUrl, oidc: config.oidc, clock, log });
    const install = installCodeAtStart(db, clock.now(), config.oidc !== undefined);
    if (install.status === 'issued') log(installCodeLine(install.code));
    if (install.status === 'blocked') log(`Install code is blocked. Issue a new one: ${NEW_CODE_COMMAND}`);
  }

  const { address } = config;
  if ('url' in address) {
    open(address.url);
  } else {
    const leave = waitingRoom(server);
    void tailscaleAddress({ socketPath: address.tailscaleSocket, clock, log, signal: closing.signal })
      .then((found) => {
        if (!found) return;
        leave();
        open(found.url, [
          'DNS for a new address can take up to 10 minutes.',
          ...(found.keyExpiry ? [keyExpiryLine(found.keyExpiry)] : []),
        ]);
      })
      .catch((error: unknown) => {
        // 주소 없이 열린 채로 남지 않게 끝낸다. 다시 띄우면 다시 기다린다.
        log(`startup failed ${error instanceof Error ? error.name : 'unknown'}`);
        process.exit(1);
      });
  }

  return {
    server,
    pause: () => app?.requests.pause() ?? true,
    close() {
      closing.abort();
      if (app) return app.close();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
