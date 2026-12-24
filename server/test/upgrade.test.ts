// 앞 릴리스(08464fb)의 서버가 만든 DB 를 지금 서버로 연다. 이미지만 갱신한 설치가 그대로여야 한다.
import { createECDH, createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { API_HEADERS, apiSigningBytes, deviceIdOf, generateSigningKey, sign, type KeyPair } from '@passknock/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { loadConfig } from '../src/config.ts';
import { Database } from '../src/db.ts';
import { serve, type Serving } from '../src/serve.ts';
import { startFakeOidc, type FakeOidc } from './fake-oidc.ts';

/** 08464fb 의 `server/src/db.ts` 가 만들던 스키마. 지금 코드에서 가져오지 않는다. */
const RELEASED_SCHEMA = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('phone', 'extension')),
    public_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE agent_tokens (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ended_at INTEGER NOT NULL,
    agent TEXT NOT NULL,
    host TEXT NOT NULL,
    status TEXT NOT NULL
  );
  CREATE TABLE confirmed_hosts (
    host TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE api_nonces (
    nonce TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE push_keys (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    public_key TEXT NOT NULL,
    private_key TEXT NOT NULL
  );
  CREATE TABLE push_subscriptions (
    device_id TEXT PRIMARY KEY REFERENCES devices (id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL
  );
  CREATE TABLE install_code (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    code_hash TEXT NOT NULL,
    failures INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE vouchers (
    to_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    signer_id TEXT NOT NULL,
    voucher TEXT NOT NULL,
    PRIMARY KEY (to_id, subject_id, signer_id)
  );
`;

const PUBLIC_URL = 'https://passknock.example.com';
const TOKEN = `pk_${randomBytes(32).toString('base64url')}`;
const vapid = generateVAPIDKeys();
const now = Date.now();

let oidc: FakeOidc;
let directory: string;
let db: Database;
let serving: Serving;
let base: string;
let phone: KeyPair;
let extension: KeyPair;
const logs: string[] = [];

async function releasedDatabase(path: string): Promise<void> {
  const old = new DatabaseSync(path);
  old.exec(RELEASED_SCHEMA);
  const add = old.prepare('INSERT INTO devices (id, kind, public_key, created_at) VALUES (?, ?, ?, ?)');
  for (const [kind, key] of [['phone', phone], ['extension', extension]] as const) {
    add.run(await deviceIdOf(key.publicKey), kind, key.publicKey, now);
  }
  old
    .prepare('INSERT INTO agent_tokens (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
    .run('agent', 'laptop', createHash('sha256').update(TOKEN).digest('hex'), now);
  old.prepare('INSERT INTO push_keys (id, public_key, private_key) VALUES (1, ?, ?)').run(vapid.publicKey, vapid.privateKey);
  old
    .prepare('INSERT INTO push_subscriptions (device_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)')
    .run(
      await deviceIdOf(phone.publicKey),
      'https://push.example.com/send/kept',
      createECDH('prime256v1').generateKeys().toString('base64url'),
      randomBytes(16).toString('base64url'),
    );
  old.close();
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'passknock-upgrade-'));
  [oidc, phone, extension] = await Promise.all([startFakeOidc(), generateSigningKey(), generateSigningKey()]);
  const path = join(directory, 'passknock.db');
  await releasedDatabase(path);

  // `main.ts` 가 하는 순서 그대로
  const config = loadConfig({
    PASSKNOCK_PUBLIC_URL: PUBLIC_URL,
    PASSKNOCK_DB: path,
    PASSKNOCK_OIDC_ISSUER: oidc.issuer,
    PASSKNOCK_OIDC_CLIENT_ID: oidc.clientId,
    PASSKNOCK_OIDC_CLIENT_SECRET: oidc.clientSecret,
    PASSKNOCK_ALLOWED_USERS: oidc.user.sub,
  });
  db = new Database(config.databasePath);
  serving = serve({ config, db, log: (line) => logs.push(line) });
  await once(serving.server.listen(0), 'listening');
  base = `http://127.0.0.1:${(serving.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await serving.close();
  db.close();
  await oidc.close();
  await rm(directory, { recursive: true, force: true });
});

async function signed(key: KeyPair, path: string): Promise<Response> {
  const nonce = crypto.randomUUID();
  const at = Date.now();
  const bytes = await apiSigningBytes({ audience: PUBLIC_URL, method: 'GET', path, time: at, nonce, body: '' });
  return fetch(`${base}${path}`, {
    headers: {
      [API_HEADERS.device]: await deviceIdOf(key.publicKey),
      [API_HEADERS.time]: String(at),
      [API_HEADERS.nonce]: nonce,
      [API_HEADERS.signature]: await sign(key.privateKey, bytes),
    },
  });
}

describe('앞 릴리스의 DB', () => {
  it('등록된 휴대폰과 확장, 알림 키가 그대로이고 설치 코드를 새로 내지 않는다', async () => {
    expect(db.installCode()).toBeUndefined();
    // 주소 기록이 없던 DB 는 경고 없이 이번 주소를 적는다.
    expect(logs.join('\n')).not.toContain('WARNING');
    expect(db.publicAddress()).toBe(PUBLIC_URL);
    expect((await signed(phone, '/api/requests')).status).toBe(200);
    expect((await signed(extension, '/devices/vouchers')).status).toBe(200);
    await expect((await signed(phone, '/api/push')).json()).resolves.toMatchObject({ publicKey: vapid.publicKey });
    expect(db.pushSubscriptions()).toHaveLength(1);
  });

  it('에이전트 토큰이 그대로 통한다', async () => {
    const initialize = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
    };
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(initialize),
    });
    expect(response.status).toBe(200);
  });

  it('로그인 방식이 그대로다', async () => {
    const login = await fetch(`${base}/auth/login`, { redirect: 'manual' });
    expect(login.headers.get('location')).toContain(oidc.issuer);
    await expect((await fetch(`${base}/auth/options`)).json()).resolves.toMatchObject({ oidc: true });
  });
});
