// 인자가 없으면 서버, `install-code` 면 새 설치 코드. 실행 파일(CommonJS)로도 묶이므로 최상위 await 를 쓰지 않는다.
import type { AddressInfo } from 'node:net';
import { loadConfig } from './config.ts';
import { Database } from './db.ts';
import { newInstallCode } from './install-code-command.ts';
import { serve as startServing } from './serve.ts';

function serve(env: NodeJS.ProcessEnv): void {
  const config = loadConfig(env);
  const db = new Database(config.databasePath);
  const { server, close } = startServing({ config, db, log: (line) => console.log(line) });

  server.listen(config.port, () => console.log(`listening ${(server.address() as AddressInfo).port}`));

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void close().then(() => db.close());
    });
  }
}

const args = process.argv.slice(2);
if (args.length === 0) serve(process.env);
else if (args.length === 1 && args[0] === 'install-code') newInstallCode(process.env);
else {
  console.error('Usage: passknock [install-code]');
  process.exitCode = 2;
}
