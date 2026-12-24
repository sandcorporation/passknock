// 첫 휴대폰을 등록하는 일회용 설치 코드. DB 에는 해시만 둔다.
import { createHash, randomInt } from 'node:crypto';
import type { Database, Device } from './db.ts';

/** 이만큼 틀리면 새 코드를 낼 때까지 막힌다. 서버를 다시 시작해도 풀리지 않는다. */
export const INSTALL_CODE_ATTEMPTS = 5;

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

/** 서버를 시작할 때. 휴대폰이 없으면 새 코드를 낸다. */
export function installCodeAtStart(db: Database, now: number): StartCode {
  return db.transaction((): StartCode => {
    if (db.hasPhone()) return { status: 'registered' };
    const failures = db.installCode()?.failures ?? 0;
    if (failures >= INSTALL_CODE_ATTEMPTS) return { status: 'blocked' };
    return { status: 'issued', code: issueInstallCode(db, now, failures) };
  });
}

export type Redemption = 'registered' | 'refused' | 'blocked' | 'conflict';

/** 코드가 맞으면 휴대폰을 등록하고 코드를 버린다. */
export function redeemInstallCode(db: Database, code: string, phone: Omit<Device, 'kind'>, now: number): Redemption {
  return db.transaction((): Redemption => {
    const issued = db.installCode();
    if (!issued) return 'refused';
    if (issued.failures >= INSTALL_CODE_ATTEMPTS) return 'blocked';
    if (issued.codeHash !== hashCode(code)) {
      db.countInstallFailure();
      return issued.failures + 1 >= INSTALL_CODE_ATTEMPTS ? 'blocked' : 'refused';
    }
    if (db.device(phone.id)) return 'conflict';
    db.insertDevice({ ...phone, kind: 'phone' }, now);
    db.deleteInstallCode();
    return 'registered';
  });
}
