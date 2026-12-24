import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { Database } from './db.ts';
import { installCodeAtStart } from './install-code.ts';

const config = loadConfig(process.env);
const db = new Database(config.databasePath);
const app = createApp({ db, publicUrl: config.publicUrl, oidc: config.oidc, log: (line) => console.log(line) });

const install = installCodeAtStart(db, Date.now());
if (install.status === 'issued') console.log(`설치 코드: ${install.code}`);
if (install.status === 'blocked') console.log('설치 코드가 막혔습니다. 새로 내려면 node server/src/new-install-code.ts');

app.server.listen(config.port, () => console.log(`listening ${config.port}`));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => db.close());
  });
}
