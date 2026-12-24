import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { Database } from './db.ts';

const config = loadConfig(process.env);
const db = new Database(config.databasePath);
const app = createApp({ db, publicUrl: config.publicUrl, log: (line) => console.log(line) });

app.server.listen(config.port, () => console.log(`listening ${config.port}`));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => db.close());
  });
}
