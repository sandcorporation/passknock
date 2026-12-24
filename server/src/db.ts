import { DatabaseSync } from 'node:sqlite';
import { deviceIdOf } from '@passknock/protocol';

export type DeviceKind = 'phone' | 'extension';

export interface Device {
  id: string;
  kind: DeviceKind;
  publicKey: string;
}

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
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS api_nonces (
    nonce TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS install_code (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    code_hash TEXT NOT NULL,
    failures INTEGER NOT NULL,
    created_at INTEGER NOT NULL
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

  addAgentToken(id: string, tokenHash: string, now: number): void {
    this.#db.prepare('INSERT INTO agent_tokens (id, token_hash, created_at) VALUES (?, ?, ?)').run(id, tokenHash, now);
  }

  agentByTokenHash(tokenHash: string): string | undefined {
    const row = this.#db.prepare('SELECT id FROM agent_tokens WHERE token_hash = ?').get(tokenHash);
    return row?.id as string | undefined;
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
