// 모든 휴대폰을 잃었을 때 서버에서 새 설치 코드를 낸다.
import { Database } from './db.ts';
import { issueInstallCode } from './install-code.ts';

const path = process.env.PASSKNOCK_DB;
if (!path) throw new Error('PASSKNOCK_DB 가 필요합니다');
const db = new Database(path);
console.log(`설치 코드: ${issueInstallCode(db, Date.now())}`);
db.close();
