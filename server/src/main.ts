// 인자가 없으면 서버, `install-code` 면 새 설치 코드, `prepare-update` 면 도는 서버에 바꿔도 되는지 묻는다.
// 실행 파일(CommonJS)로도 묶이므로 최상위 await 를 쓰지 않는다.
import type { AddressInfo } from 'node:net';
import { loadConfig } from './config.ts';
import { Database } from './db.ts';
import { newInstallCode } from './install-code-command.ts';
import { serve as startServing } from './serve.ts';
import { listenUpdateCheck, prepareUpdate, updateCheckPath } from './update-check.ts';

function serve(env: NodeJS.ProcessEnv): void {
  const config = loadConfig(env);
  const db = new Database(config.databasePath);
  const log = (line: string) => console.log(line);
  const { server, close, pause } = startServing({ config, db, log });
  const closeUpdateCheck = listenUpdateCheck(updateCheckPath(config.databasePath), pause, log);

  server.listen(config.port, () => console.log(`listening ${(server.address() as AddressInfo).port}`));

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void Promise.all([close(), closeUpdateCheck()]).then(() => db.close());
    });
  }
}

const args = process.argv.slice(2);
if (args.length === 0) serve(process.env);
else if (args.length === 1 && args[0] === 'install-code') newInstallCode(process.env);
else if (args.length === 1 && args[0] === 'prepare-update') void prepareUpdate(process.env);
else {
  console.error('Usage: passknock [install-code|prepare-update]');
  process.exitCode = 2;
}
