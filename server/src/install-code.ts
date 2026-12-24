// 첫 휴대폰을 등록하는 일회용 설치 코드. DB 에는 해시만 둔다.
import { createHash, randomInt } from 'node:crypto';
import type { Database, Device } from './db.ts';

/** OIDC 가 있을 때. 이만큼 틀리면 새 코드를 낼 때까지 막힌다. 서버를 다시 시작해도 풀리지 않는다. */
export const INSTALL_CODE_ATTEMPTS = 5;

/** OIDC 가 없을 때. 서버 전체에서 이 시간에 이만큼까지 틀린 답으로 받는다. */
export const WRONG_CODE_LIMIT = 5;
export const WRONG_CODE_WINDOW_MS = 60_000;

/** 틀린 답 하나를 센다. 한도를 넘었으면 거짓. */
export type CountWrongCode = (now: number) => boolean;

/**
 * 주소가 공개돼 있어 모르는 사람이 주인을 막을 수 있으므로, 틀린 답만 늦추고 코드는 버리지도 막지도 않는다.
 * 코드는 60비트다.
 */
export function wrongCodeWindow(): CountWrongCode {
  let recent: number[] = [];
  return (now) => {
    recent = recent.filter((at) => now - at < WRONG_CODE_WINDOW_MS);
    if (recent.length >= WRONG_CODE_LIMIT) return false;
    recent.push(now);
    return true;
  };
}

// 손으로 옮겨 적으므로 헷갈리는 글자(I·L·O·U)를 뺀다.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function hashCode(code: string): string {
  const normalized = code.toUpperCase().replace(/[\s-]/g, '').replaceAll('O', '0').replace(/[IL]/g, '1');
  return createHash('sha256').update(normalized).digest('hex');
}

/** 앞 코드를 버리고 새 코드를 낸다. `failures` 를 주면 틀린 횟수를 이어 간다. */
export function issueInstallCode(db: Database, now: number, failures = 0): string {
  const group = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  const code = `${group()}-${group()}-${group()}`;
  db.putInstallCode(hashCode(code), failures, now);
  return code;
}

export type StartCode = { status: 'issued'; code: string } | { status: 'registered' } | { status: 'blocked' };

/** 서버를 시작할 때. 휴대폰이 없으면 새 코드를 낸다. 틀린 횟수로 막는 것은 OIDC 가 있을 때뿐이다. */
export function installCodeAtStart(db: Database, now: number, oidc: boolean): StartCode {
  return db.transaction((): StartCode => {
    if (db.hasPhone()) return { status: 'registered' };
    const failures = db.installCode()?.failures ?? 0;
    if (oidc && failures >= INSTALL_CODE_ATTEMPTS) return { status: 'blocked' };
    return { status: 'issued', code: issueInstallCode(db, now, failures) };
  });
}

export type Redemption = 'registered' | 'refused' | 'blocked' | 'conflict';

/** 지금 받을 수 있는 코드가 있는지 */
export function hasLiveInstallCode(db: Database, oidc: boolean): boolean {
  const issued = db.installCode();
  return issued !== undefined && !(oidc && issued.failures >= INSTALL_CODE_ATTEMPTS);
}

/**
 * 코드가 맞으면 휴대폰을 등록하고 코드를 버린다.
 * `countWrong` 을 주면(OIDC 가 없을 때) 맞는 코드는 언제나 받고, DB 의 틀린 횟수는 보지도 적지도 않는다.
 */
export function redeemInstallCode(
  db: Database,
  code: string,
  phone: Omit<Device, 'kind'>,
  now: number,
  countWrong?: CountWrongCode,
): Redemption {
  return db.transaction((): Redemption => {
    const issued = db.installCode();
    if (!countWrong && issued && issued.failures >= INSTALL_CODE_ATTEMPTS) return 'blocked';
    if (issued?.codeHash !== hashCode(code)) {
      if (countWrong) return countWrong(now) ? 'refused' : 'blocked';
      if (!issued) return 'refused';
      db.countInstallFailure();
      return issued.failures + 1 >= INSTALL_CODE_ATTEMPTS ? 'blocked' : 'refused';
    }
    if (db.device(phone.id)) return 'conflict';
    db.insertDevice({ ...phone, kind: 'phone' }, now);
    db.deleteInstallCode();
    return 'registered';
  });
}
