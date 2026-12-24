// passknock 서버를 따로 띄우고 로그 줄을 모은다.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../server/src/main.ts', import.meta.url));

async function freePort(): Promise<number> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  return port;
}

export interface ServerProcess {
  url: string;
  logs: string[];
  /** `from` 번째 줄부터 그 글이 든 로그 줄이 나올 때까지 */
  logged(text: string, from?: number): Promise<void>;
  /** 같은 자리와 DB 로 다시 띄운다. 메모리에 있던 요청은 사라진다. */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

export async function startServer(databasePath: string, env: Record<string, string>): Promise<ServerProcess> {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const logs: string[] = [];
  const waiting = new Set<() => void>();
  const logged = (text: string, from = 0) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (!logs.slice(from).some((line) => line.includes(text))) return;
        waiting.delete(check);
        resolve();
      };
      waiting.add(check);
      check();
    });

  async function launch() {
    const from = logs.length;
    const child = spawn(process.execPath, [MAIN], {
      env: { ...process.env, ...env, PASSKNOCK_PUBLIC_URL: url, PASSKNOCK_DB: databasePath, PASSKNOCK_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', (line) => {
        logs.push(line);
        for (const check of waiting) check();
      });
    }
    await logged('listening', from);
    return child;
  }

  let child = await launch();
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  return {
    url,
    logs,
    logged,
    async restart() {
      await stop();
      child = await launch();
    },
    stop,
  };
}
