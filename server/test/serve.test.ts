// 시작 순서: 공개 주소를 직접 넣은 때, Tailscale 을 기다리는 때, 주소가 앞과 달라진 때.
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { PROTOCOL_VERSION } from '@passknock/protocol';
import jsqr from 'jsqr';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { PublicAddress } from '../src/config.ts';
import { Database } from '../src/db.ts';
import { serve, type Serving } from '../src/serve.ts';
import { STATUS_POLL_MS } from '../src/tailscale.ts';
import { fakeTailscale, type FakeStatus } from './fake-tailscale.ts';
import { device, fakeClock, PUBLIC_URL } from './harness.ts';

// CommonJS 모듈인데 타입은 ESM 의 기본 내보내기로 적혀 있다.
const jsQR = jsqr as unknown as typeof jsqr.default;
const AUTH_URL = 'https://login.tailscale.com/a/0123456789';
const FEATURE_URL = 'https://login.tailscale.com/f/funnel?node=example';
const EXPIRY = '2027-06-23T00:00:00Z';
const READY: FakeStatus = {
  BackendState: 'Running',
  Self: { DNSName: 'passknock.example.com.', CapMap: { https: null, funnel: null }, KeyExpiry: EXPIRY },
};

let db: Database;
let time: ReturnType<typeof fakeClock>;
let tailscale: Awaited<ReturnType<typeof fakeTailscale>>;
let logs: string[];
const waiting = new Set<() => void>();
const running: Serving[] = [];

function log(line: string): void {
  logs.push(line);
  for (const check of waiting) check();
}

const logged = (text: string) =>
  new Promise<string>((resolve) => {
    const check = () => {
      const line = logs.find((entry) => entry.includes(text));
      if (line === undefined) return;
      waiting.delete(check);
      resolve(line);
    };
    waiting.add(check);
    check();
  });

async function start(address: PublicAddress) {
  const serving = serve({ config: { address, databasePath: ':memory:', port: 0, oidc: undefined }, db, log, clock: time.clock });
  running.push(serving);
  await once(serving.server.listen(0), 'listening');
  const base = `127.0.0.1:${(serving.server.address() as AddressInfo).port}`;
  return { serving, base };
}

/** 다음 조회까지의 기다림이 걸리면 상태를 바꾸고 시각을 당긴다. */
async function next(status: FakeStatus): Promise<void> {
  await time.scheduled(STATUS_POLL_MS);
  tailscale.state.status = status;
  time.advance(STATUS_POLL_MS);
}

/** 로그의 QR 을 화면에 보이는 대로 그려 다시 읽는다. 채운 칸이 밝고, 글자 한 칸이 위아래 두 점이다. */
function scan(): string | undefined {
  const rows = logs.filter((line) => line.includes('\x1b['));
  expect(rows.every((row) => row.startsWith('\x1b[38;5;231m\x1b[48;5;16m') && row.endsWith('\x1b[0m'))).toBe(true);
  // eslint-disable-next-line no-control-regex
  const cells = rows.map((row) => [...row.replace(/\x1b\[[0-9;]*m/g, '')]);
  const scale = 4;
  const width = cells[0]!.length * scale;
  const height = cells.length * 2 * scale;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cell = cells[Math.floor(y / scale / 2)]![Math.floor(x / scale)]!;
      const top = Math.floor(y / scale) % 2 === 0;
      const light = cell === '█' || (top ? cell === '▀' : cell === '▄');
      if (!light) pixels.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
  return jsQR(pixels, width, height, { inversionAttempts: 'dontInvert' })?.data;
}

const codes = () => logs.filter((line) => line.startsWith('Install code: '));

/** 로그의 설치 코드로 휴대폰을 등록한다. */
async function register(base: string, origin: string): Promise<number> {
  const { publicKey } = await device();
  const response = await fetch(`http://${base}/auth/phone`, {
    method: 'POST',
    headers: { origin },
    body: JSON.stringify({ v: PROTOCOL_VERSION, code: codes()[0]?.split(' ').at(-1) ?? 'none', publicKey }),
  });
  return response.status;
}

/** 웹소켓을 열어 본 결과: 거절한 상태 코드, 또는 열리면 101 */
function upgrade(base: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${base}/extension`);
    ws.on('unexpected-response', (req, res) => {
      resolve(res.statusCode!);
      req.destroy();
    });
    ws.on('open', () => {
      resolve(101);
      ws.terminate();
    });
    ws.on('error', reject);
  });
}

beforeEach(async () => {
  logs = [];
  db = new Database(':memory:');
  time = fakeClock();
  tailscale = await fakeTailscale();
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((serving) => serving.close()));
  waiting.clear();
  await tailscale.close();
  db.close();
});

describe('주소를 직접 넣은 서버', () => {
  it('열기 전에 주소, 그 주소의 QR, 설치 코드를 낸다', async () => {
    const { base } = await start({ url: PUBLIC_URL });
    expect(logs[0]).toBe(`Public address: ${PUBLIC_URL}`);
    expect(scan()).toBe(PUBLIC_URL);
    expect(codes()).toHaveLength(1);
    expect(await register(base, PUBLIC_URL)).toBe(204);
  });
});

describe('Tailscale 을 기다리는 서버', () => {
  it('기다리는 동안 /healthz 만 200 이고 등록되지 않는다', async () => {
    await tailscale.listen();
    tailscale.state.status = { BackendState: 'NeedsLogin', AuthURL: AUTH_URL };
    const { base } = await start({ tailscaleSocket: tailscale.socketPath });
    await logged(AUTH_URL);

    expect((await fetch(`http://${base}/healthz`)).status).toBe(200);
    for (const path of ['/', '/app.js', '/auth/options', '/api/requests', '/mcp', '/pair']) {
      expect((await fetch(`http://${base}${path}`)).status, path).toBe(503);
    }
    expect(await register(base, PUBLIC_URL)).toBe(503);
    expect(await upgrade(base)).toBe(503);
    expect(db.devices()).toEqual([]);
    expect(db.installCode()).toBeUndefined();
    expect(logs).toEqual([`Log in to Tailscale to get an address: ${AUTH_URL}`]);
  });

  it('로그인, HTTPS, funnel 이 다 되면 주소, QR, 설치 코드, 만료 날짜를 내고 열린다', async () => {
    const { base } = await start({ tailscaleSocket: tailscale.socketPath });
    await logged('cannot read its socket (ENOENT)');
    await tailscale.listen();
    await next({ BackendState: 'NeedsLogin', AuthURL: AUTH_URL });
    await logged(AUTH_URL);
    // 같은 까닭은 다시 적지 않는다.
    await next({ BackendState: 'NeedsLogin', AuthURL: AUTH_URL });

    tailscale.state.featureUrl = FEATURE_URL;
    await next({ ...READY, Self: { ...READY.Self, CapMap: {} } });
    await logged(`turn on HTTPS certificates and Funnel at ${FEATURE_URL}`);
    await next({ ...READY, Self: { ...READY.Self, CapMap: { https: null } } });
    await logged(`turn on Funnel at ${FEATURE_URL}`);
    expect(codes()).toEqual([]);
    expect(logs.filter((line) => line.includes(AUTH_URL))).toHaveLength(1);
    expect((await fetch(`http://${base}/auth/options`)).status).toBe(503);

    await next(READY);
    await logged('Install code: ');
    expect(logs).toContain(`Public address: ${PUBLIC_URL}`);
    expect(scan()).toBe(PUBLIC_URL);
    expect(logs.join('\n')).toContain('up to 10 minutes');
    expect(logs.join('\n')).toContain(`Tailscale key expires on ${EXPIRY}`);
    expect(await upgrade(base)).toBe(101);
    expect(await register(base, PUBLIC_URL)).toBe(204);
  });

  it.each([
    ['HTTPS', { funnel: null }, 'HTTPS certificates at https://login.tailscale.com/admin/dns '],
    ['funnel', { https: null }, 'Funnel at https://login.tailscale.com/admin/acls '],
  ])('%s 가 없고 켜기 주소를 못 받으면 관리 콘솔을 알리고 코드를 내지 않는다', async (_missing, CapMap, expected) => {
    await tailscale.listen();
    tailscale.state.status = { ...READY, Self: { ...READY.Self, CapMap } };
    await start({ tailscaleSocket: tailscale.socketPath });

    expect(await logged('turn on')).toContain(expected);
    await time.scheduled(STATUS_POLL_MS);
    expect(logs).toHaveLength(1);
    expect(db.installCode()).toBeUndefined();
  });

  it('닫으면 기다림이 풀리고 더 묻지 않는다', async () => {
    await tailscale.listen();
    const { serving } = await start({ tailscaleSocket: tailscale.socketPath });
    await time.scheduled(STATUS_POLL_MS);
    const asked = tailscale.state.calls.length;

    await serving.close();
    time.advance(STATUS_POLL_MS);

    expect(serving.server.listening).toBe(false);
    expect(tailscale.state.calls).toHaveLength(asked);
  });
});

describe('공개 주소가 앞과 다를 때', () => {
  const OLD = 'https://old.example.com';
  const warning = () => logs.find((line) => line.includes('WARNING: the public address changed'));
  async function addPhone(): Promise<void> {
    await db.addDevice('phone', (await device()).publicKey, time.clock.now());
  }

  it('등록된 기기가 있으면 앞 주소, 새 주소, 새 코드 명령을 알리고 뜬다. 되돌리면 조용하다', async () => {
    await addPhone();
    db.putPublicAddress(OLD);

    for (const round of [1, 2]) {
      logs = [];
      const { base } = await start({ url: PUBLIC_URL });
      expect(warning(), `${round}`).toContain(`previous: ${OLD}\n  new:      ${PUBLIC_URL}\n`);
      expect(warning()).toContain('docker compose exec passknock passknock install-code');
      expect((await fetch(`http://${base}/healthz`)).status).toBe(200);
    }
    logs = [];
    await start({ url: OLD });
    expect(warning()).toBeUndefined();
    expect(db.publicAddress()).toBe(OLD);
  });

  it('기록이 없는 앞 판의 DB 는 조용히 이번 주소를 적는다', async () => {
    await addPhone();
    await start({ url: PUBLIC_URL });
    expect(warning()).toBeUndefined();
    expect(db.publicAddress()).toBe(PUBLIC_URL);
  });

  it('등록된 기기가 없으면 알리지 않고 새 주소를 적는다', async () => {
    db.putPublicAddress(OLD);
    await start({ url: PUBLIC_URL });
    expect(warning()).toBeUndefined();
    expect(db.publicAddress()).toBe(PUBLIC_URL);
  });

  it('새 주소에서 설치 코드로 등록하면 그 주소를 적는다', async () => {
    await db.addDevice('extension', (await device()).publicKey, time.clock.now());
    db.putPublicAddress(OLD);
    const { base } = await start({ url: PUBLIC_URL });
    expect(warning()).toBeDefined();

    expect(await register(base, PUBLIC_URL)).toBe(204);

    expect(db.publicAddress()).toBe(PUBLIC_URL);
  });
});
