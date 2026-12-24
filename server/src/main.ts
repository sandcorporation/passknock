// 인자가 없으면 서버, `install-code` 면 새 설치 코드. 실행 파일(CommonJS)로도 묶이므로 최상위 await 를 쓰지 않는다.
import type { AddressInfo } from 'node:net';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { Database } from './db.ts';
import { installCodeLine, newInstallCode } from './install-code-command.ts';
import { installCodeAtStart } from './install-code.ts';

function serve(env: NodeJS.ProcessEnv): void {
  const config = loadConfig(env);
  const db = new Database(config.databasePath);
  const app = createApp({ db, publicUrl: config.publicUrl, oidc: config.oidc, log: (line) => console.log(line) });

  const install = installCodeAtStart(db, Date.now(), config.oidc !== undefined);
  if (install.status === 'issued') console.log(installCodeLine(install.code));
  if (install.status === 'blocked') {
    console.log('Install code is blocked. Issue a new one: docker compose exec passknock passknock install-code');
  }

  app.server.listen(config.port, () => console.log(`listening ${(app.server.address() as AddressInfo).port}`));

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void app.close().then(() => db.close());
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
