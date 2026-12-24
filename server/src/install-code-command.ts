// 서버의 `install-code` 명령. 모든 휴대폰을 잃었을 때 새 설치 코드를 낸다.
import { Database } from './db.ts';
import { issueInstallCode } from './install-code.ts';

export const installCodeLine = (code: string): string => `Install code: ${code}`;

export function newInstallCode(env: NodeJS.ProcessEnv): void {
  const path = env.PASSKNOCK_DB;
  if (!path) throw new Error('PASSKNOCK_DB is required');
  const db = new Database(path);
  console.log(installCodeLine(issueInstallCode(db, Date.now())));
  db.close();
}
