import { DatabaseSync } from 'node:sqlite';
import { deviceIdOf, Voucher, type HistoryEntry, type LoginStatus } from '@passknock/protocol';

export type DeviceKind = 'phone' | 'extension';

export interface Device {
  id: string;
  kind: DeviceKind;
  publicKey: string;
}

export interface PushSubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface Listed {
  id: string;
  createdAt: number;
}

/** 기록은 최근 것만 남긴다. */
export const HISTORY_LIMIT = 1_000;

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 2000;
  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('phone', 'extension')),
    public_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agent_tokens (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ended_at INTEGER NOT NULL,
    agent TEXT NOT NULL,
    host TEXT NOT NULL,
    status TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS confirmed_hosts (
    host TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS api_nonces (
    nonce TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS push_keys (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    public_key TEXT NOT NULL,
    private_key TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    device_id TEXT PRIMARY KEY REFERENCES devices (id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS install_code (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    code_hash TEXT NOT NULL,
    failures INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS public_address (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    url TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS vouchers (
    to_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    signer_id TEXT NOT NULL,
    voucher TEXT NOT NULL,
    PRIMARY KEY (to_id, subject_id, signer_id)
  );
`;

export class Database {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(SCHEMA);
  }

  /** `run` 이 던지면 되돌린다. 다른 프로세스의 쓰기와도 겹치지 않는다. */
  transaction<T>(run: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  async addDevice(kind: DeviceKind, publicKey: string, now: number): Promise<Device> {
    const device = { id: await deviceIdOf(publicKey), kind, publicKey };
    this.insertDevice(device, now);
    return device;
  }

  insertDevice({ id, kind, publicKey }: Device, now: number): void {
    this.#db
      .prepare('INSERT INTO devices (id, kind, public_key, created_at) VALUES (?, ?, ?, ?)')
      .run(id, kind, publicKey, now);
  }

  hasPhone(): boolean {
    return this.#db.prepare("SELECT 1 FROM devices WHERE kind = 'phone' LIMIT 1").get() !== undefined;
  }

  /** 등록된 기기가 묶인 공개 주소 */
  publicAddress(): string | undefined {
    return this.#db.prepare('SELECT url FROM public_address').get()?.url as string | undefined;
  }

  putPublicAddress(url: string): void {
    this.#db.prepare('INSERT OR REPLACE INTO public_address (id, url) VALUES (1, ?)').run(url);
  }

  installCode(): { codeHash: string; failures: number } | undefined {
    const row = this.#db.prepare('SELECT code_hash, failures FROM install_code').get();
    return row && { codeHash: row.code_hash as string, failures: row.failures as number };
  }

  putInstallCode(codeHash: string, failures: number, now: number): void {
    this.#db
      .prepare('INSERT OR REPLACE INTO install_code (id, code_hash, failures, created_at) VALUES (1, ?, ?, ?)')
      .run(codeHash, failures, now);
  }

  countInstallFailure(): void {
    this.#db.exec('UPDATE install_code SET failures = failures + 1');
  }

  deleteInstallCode(): void {
    this.#db.exec('DELETE FROM install_code');
  }

  device(id: string): Device | undefined {
    const row = this.#db.prepare('SELECT id, kind, public_key FROM devices WHERE id = ?').get(id);
    if (!row) return undefined;
    return { id: row.id as string, kind: row.kind as DeviceKind, publicKey: row.public_key as string };
  }

  /** 공개 키와 서명만 담긴다. */
  putVoucher(voucher: Voucher, subjectId: string): void {
    this.#db
      .prepare('INSERT OR REPLACE INTO vouchers (to_id, subject_id, signer_id, voucher) VALUES (?, ?, ?, ?)')
      .run(voucher.to, subjectId, voucher.signerId, JSON.stringify(voucher));
  }

  vouchersFor(deviceId: string): Voucher[] {
    const rows = this.#db.prepare('SELECT voucher FROM vouchers WHERE to_id = ?').all(deviceId);
    return rows.map((row) => Voucher.parse(JSON.parse(row.voucher as string)));
  }

  devices(): (Listed & { kind: DeviceKind })[] {
    return this.#db
      .prepare('SELECT id, kind, created_at FROM devices ORDER BY created_at, id')
      .all()
      .map((row) => ({ id: row.id as string, kind: row.kind as DeviceKind, createdAt: row.created_at as number }));
  }

  /** 있던 것을 지웠으면 참. 그 기기에게 한, 그 기기에 대한 보증도 지운다. */
  deleteDevice(id: string): boolean {
    // 그 기기가 서명한 보증은 남긴다. 휴대폰을 바꾼 뒤에도 아직 받지 못한 기기가 새 휴대폰을 고정할 수 있어야 한다.
    this.#db.prepare('DELETE FROM vouchers WHERE to_id = ? OR subject_id = ?').run(id, id);
    return this.#db.prepare('DELETE FROM devices WHERE id = ?').run(id).changes === 1;
  }

  /** 처음이면 `generate` 로 만들어 둔다. */
  pushKeys(generate: () => VapidKeys): VapidKeys {
    return this.transaction(() => {
      const row = this.#db.prepare('SELECT public_key, private_key FROM push_keys').get();
      if (row) return { publicKey: row.public_key as string, privateKey: row.private_key as string };
      const keys = generate();
      this.#db.prepare('INSERT INTO push_keys (id, public_key, private_key) VALUES (1, ?, ?)').run(keys.publicKey, keys.privateKey);
      return keys;
    });
  }

  /** 기기마다 하나. 같은 주소를 쓰던 구독은 밀려난다. */
  putPushSubscription(deviceId: string, { endpoint, p256dh, auth }: PushSubscriptionRow): void {
    this.#db
      .prepare('INSERT OR REPLACE INTO push_subscriptions (device_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)')
      .run(deviceId, endpoint, p256dh, auth);
  }

  pushSubscription(deviceId: string): PushSubscriptionRow | undefined {
    return this.pushSubscriptions(deviceId)[0];
  }

  pushSubscriptions(deviceId?: string): PushSubscriptionRow[] {
    const query = this.#db.prepare(
      'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE ?1 IS NULL OR device_id = ?1',
    );
    return query.all(deviceId ?? null).map((row) => ({
      endpoint: row.endpoint as string,
      p256dh: row.p256dh as string,
      auth: row.auth as string,
    }));
  }

  deletePushSubscription(deviceId: string): void {
    this.#db.prepare('DELETE FROM push_subscriptions WHERE device_id = ?').run(deviceId);
  }

  deletePushEndpoint(endpoint: string): void {
    this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }

  addAgentToken(id: string, name: string, tokenHash: string, now: number): void {
    this.#db
      .prepare('INSERT INTO agent_tokens (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(id, name, tokenHash, now);
  }

  agentTokens(): (Listed & { name: string })[] {
    return this.#db
      .prepare('SELECT id, name, created_at FROM agent_tokens ORDER BY created_at, id')
      .all()
      .map((row) => ({ id: row.id as string, name: row.name as string, createdAt: row.created_at as number }));
  }

  /** 폐기한 토큰이면 undefined */
  agentName(id: string): string | undefined {
    const row = this.#db.prepare('SELECT name FROM agent_tokens WHERE id = ?').get(id);
    return row?.name as string | undefined;
  }

  deleteAgentToken(id: string): void {
    this.#db.prepare('DELETE FROM agent_tokens WHERE id = ?').run(id);
  }

  addHistory({ endedAt, agent, host, status }: HistoryEntry): void {
    this.#db
      .prepare('INSERT INTO history (ended_at, agent, host, status) VALUES (?, ?, ?, ?)')
      .run(endedAt, agent, host, status);
    this.#db.prepare('DELETE FROM history WHERE id <= (SELECT max(id) FROM history) - ?').run(HISTORY_LIMIT);
  }

  /** 최근 것부터 */
  history(): HistoryEntry[] {
    return this.#db
      .prepare('SELECT ended_at, agent, host, status FROM history ORDER BY id DESC')
      .all()
      .map((row) => ({
        endedAt: row.ended_at as number,
        agent: row.agent as string,
        host: row.host as string,
        status: row.status as LoginStatus,
      }));
  }

  agentByTokenHash(tokenHash: string): string | undefined {
    const row = this.#db.prepare('SELECT id FROM agent_tokens WHERE token_hash = ?').get(tokenHash);
    return row?.id as string | undefined;
  }

  /** 휴대폰에서 주소를 확인한 호스트. 호스트 말고는 적지 않는다. */
  confirmHost(host: string, now: number): void {
    this.#db.prepare('INSERT OR IGNORE INTO confirmed_hosts (host, created_at) VALUES (?, ?)').run(host, now);
  }

  isHostConfirmed(host: string): boolean {
    return this.#db.prepare('SELECT 1 FROM confirmed_hosts WHERE host = ?').get(host) !== undefined;
  }

  /** 처음 보는 nonce 면 적고 참. */
  useNonce(nonce: string, expiresAt: number, now: number): boolean {
    this.#db.prepare('DELETE FROM api_nonces WHERE expires_at < ?').run(now);
    const result = this.#db
      .prepare('INSERT OR IGNORE INTO api_nonces (nonce, expires_at) VALUES (?, ?)')
      .run(nonce, expiresAt);
    return result.changes === 1;
  }

  close(): void {
    this.#db.close();
  }
}
