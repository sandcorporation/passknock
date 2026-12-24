// 갱신 물음: 도커의 `updater` 가 컨테이너 안에서 `passknock prepare-update` 로 도는 서버에 바꿔도 되는지 묻는다.
// 명령은 서버와 다른 프로세스라 메모리의 요청을 못 본다. 공개 포트가 아니라 유닉스 소켓으로 묻는다.
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PAUSE_MS } from './requests.ts';

export type UpdateAnswer = 'ready' | 'busy' | 'none';

/** `ready` 는 0. 이 물음을 모르는 옛 판은 2 로 끝난다(`main.ts` 의 Usage). */
export const EXIT_CODE: Record<UpdateAnswer, number> = { ready: 0, none: 1, busy: 3 };

const ANSWER_TIMEOUT_MS = 5_000;

/** DB 마다 하나. 볼륨이 아니라 컨테이너 안에서만 보이는 임시 폴더에 둔다. */
export const updateCheckPath = (databasePath: string): string =>
  join(tmpdir(), `passknock-${createHash('sha256').update(resolve(databasePath)).digest('hex').slice(0, 16)}.sock`);

/** 접속이 곧 물음이다. 돌려준 함수가 닫는다. 열지 못해도 서버는 돌고, 답이 없으니 갱신만 하지 않는다. */
export function listenUpdateCheck(path: string, pause: () => boolean, log: (line: string) => void): () => Promise<void> {
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy());
    socket.end(pause() ? 'ready\n' : 'busy\n', () => socket.destroy());
  });
  server.on('error', (error: NodeJS.ErrnoException) => log(`update check unavailable: ${error.code ?? error.name}`));
  try {
    // 강제로 꺼진 앞 프로세스가 남긴 파일
    rmSync(path, { force: true });
  } catch {
    // 지우지 못하면 `listen` 이 실패해 위에서 적는다.
  }
  server.listen(path);
  return () => new Promise((done) => server.close(() => done()));
}

export function askRunningServer(path: string, timeoutMs = ANSWER_TIMEOUT_MS): Promise<UpdateAnswer> {
  return new Promise((done) => {
    let text = '';
    const socket = connect(path);
    const finish = (answer: UpdateAnswer) => {
      socket.destroy();
      done(answer);
    };
    socket.setEncoding('utf8');
    socket.setTimeout(timeoutMs, () => finish('none'));
    socket.on('data', (chunk: string) => (text += chunk));
    socket.on('error', () => finish('none'));
    socket.on('end', () => finish(text === 'ready\n' ? 'ready' : text === 'busy\n' ? 'busy' : 'none'));
  });
}

const LINES: Record<UpdateAnswer, string> = {
  ready: `ready: new login requests are refused for ${PAUSE_MS / 1000} seconds`,
  busy: 'busy: a login request is open',
  none: 'no answer from the running server',
};

export async function prepareUpdate(env: NodeJS.ProcessEnv): Promise<void> {
  const path = env.PASSKNOCK_DB;
  if (!path) throw new Error('PASSKNOCK_DB is required');
  const answer = await askRunningServer(updateCheckPath(path));
  console.log(LINES[answer]);
  process.exitCode = EXIT_CODE[answer];
}
