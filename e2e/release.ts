// 호환 시험이 쓰는 지금 릴리스: 공개 이미지의 서버와 GitHub Release 의 확장 zip.
// `node e2e/release.ts` 가 시험 앞에 받아 둔다. 시험의 시간 한도 안에서는 받지 않는다.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { freeAddress, serverLogs, type ServerProcess } from './server-process.ts';

const COMMIT = '08464fb6223c383e0dda912c05f2962fbdab9c44';
const IMAGE = `ghcr.io/sandcorporation/passknock:${COMMIT}@sha256:202cff847290afa1ad1061f5ae9ca76823a510bd68fd79e35719f5f809361e40`;
const ZIP = `https://github.com/sandcorporation/passknock/releases/download/sha-${COMMIT}/passknock-extension.zip`;
const ZIP_SHA256 = '566159a2639e15b25bffda3936062e263aa60148e73d9eb4adf3601f96beec73';
const DIRECTORY = fileURLToPath(new URL('../dist/release/', import.meta.url));
/** 지금 릴리스의 확장을 푼 폴더 */
export const RELEASE_EXTENSION = `${DIRECTORY}${COMMIT}`;

async function prepare(): Promise<void> {
  try {
    execFileSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' });
  } catch {
    execFileSync('docker', ['pull', '--quiet', IMAGE], { stdio: 'inherit' });
  }
  if (existsSync(RELEASE_EXTENSION)) return;
  const response = await fetch(ZIP);
  if (!response.ok) throw new Error(`release zip ${response.status}`);
  const content = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(content).digest('hex') !== ZIP_SHA256) throw new Error('release zip checksum mismatch');
  const zip = `${RELEASE_EXTENSION}.zip`;
  const unpacked = `${RELEASE_EXTENSION}.partial`;
  await mkdir(DIRECTORY, { recursive: true });
  await rm(unpacked, { recursive: true, force: true });
  await writeFile(zip, content);
  execFileSync('unzip', ['-q', zip, '-d', unpacked]);
  // 반쯤 푼 폴더를 다음 실행이 다 된 것으로 보지 않게 마지막에 옮긴다.
  await rename(unpacked, RELEASE_EXTENSION);
}

const unsupported = (): never => {
  throw new Error('릴리스 이미지의 서버는 다시 띄우거나 시각을 당기지 않는다');
};

/** 지금 릴리스의 서버 이미지. 시험의 가짜 OIDC 에 `localhost` 로 닿게 호스트 망을 쓴다. DB 는 컨테이너의 메모리에 둔다. */
export async function startReleaseServer(_databasePath: string, env: Record<string, string>): Promise<ServerProcess> {
  const { port, url } = await freeAddress();
  const { logs, logged, collect } = serverLogs();
  const name = `passknock-e2e-${randomUUID().slice(0, 8)}`;
  const variables = { ...env, PASSKNOCK_PUBLIC_URL: url, PASSKNOCK_PORT: String(port) };
  const child = spawn(
    'docker',
    [
      ...['run', '--rm', '--pull', 'never', '--name', name, '--network', 'host', '--tmpfs', '/data:mode=1777'],
      ...Object.entries(variables).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
      IMAGE,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  collect(child);
  const exited = once(child, 'exit');
  const remove = () => void execFileSync('docker', ['rm', '--force', '--volumes', name], { stdio: 'ignore' });
  // 준비가 중간에 실패하면 `stop` 이 불리지 않는다. 컨테이너는 작업자 프로세스가 끝나도 남는다.
  process.once('exit', remove);
  await Promise.race([
    logged('listening'),
    exited.then(() => Promise.reject(new Error(`release server exited:\n${logs.join('\n')}`))),
  ]);
  return {
    url,
    logs,
    logged,
    expireRequests: unsupported,
    flushed: unsupported,
    restart: unsupported,
    async stop() {
      process.off('exit', remove);
      remove();
      await exited;
    },
  };
}

if (import.meta.main) await prepare();
