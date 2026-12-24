// passknock 서버를 따로 띄우고 로그 줄을 모은다.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../server/src/main.ts', import.meta.url));
/** 만료를 당기고 로그를 다 받게 하는 것. 제품 코드는 그대로다. */
const CONTROL = new URL('./server-control.ts', import.meta.url).href;

async function freePort(): Promise<number> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  return port;
}

/** 서버를 띄운 자식의 두 출력에서 줄을 모은다. */
export function serverLogs() {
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
  const collect = (child: ChildProcess) => {
    for (const stream of [child.stdout!, child.stderr!]) {
      createInterface({ input: stream }).on('line', (line) => {
        logs.push(line);
        for (const check of waiting) check();
      });
    }
  };
  return { logs, logged, collect };
}

export async function freeAddress(): Promise<{ port: number; url: string }> {
  const port = await freePort();
  return { port, url: `http://localhost:${port}` };
}

export interface ServerProcess {
  url: string;
  logs: string[];
  /** `from` 번째 줄부터 그 글이 든 로그 줄이 나올 때까지 */
  logged(text: string, from?: number): Promise<void>;
  /** 서버의 10분 타이머(요청 만료, 끝난 요청 버리기)를 지금 부른다. */
  expireRequests(): void;
  /** 여기까지 서버가 낸 줄이 `logs` 에 다 들어올 때까지 */
  flushed(): Promise<void>;
  /** 같은 자리와 DB 로 다시 띄운다. 메모리에 있던 요청은 사라진다. `changes` 는 바꿀 환경변수다. */
  restart(changes?: Record<string, string>): Promise<void>;
  stop(): Promise<void>;
}

export async function startServer(databasePath: string, env: Record<string, string>): Promise<ServerProcess> {
  const { port, url } = await freeAddress();
  const { logs, logged, collect } = serverLogs();

  async function launch() {
    const from = logs.length;
    const child = spawn(process.execPath, ['--import', CONTROL, MAIN], {
      // 공개 주소는 `restart` 로 바꿔 볼 수 있다.
      env: { ...process.env, PASSKNOCK_PUBLIC_URL: url, ...env, PASSKNOCK_DB: databasePath, PASSKNOCK_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    collect(child);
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
    expireRequests: () => void child.send('expire'),
    async flushed() {
      const from = logs.length;
      const mark = randomUUID();
      child.send({ mark });
      // 두 출력은 따로 오므로 둘 다 기다린다.
      await Promise.all([logged(`out ${mark}`, from), logged(`err ${mark}`, from)]);
    },
    async restart(changes) {
      env = { ...env, ...changes };
      await stop();
      child = await launch();
    },
    stop,
  };
}
