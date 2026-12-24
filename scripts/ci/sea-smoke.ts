// 서버를 Node 단일 실행 파일로 묶어 띄우고 /healthz·휴대폰 웹·install-code 를 본다. 결과물은 남기지 않는다.
//   pnpm build 뒤에 node scripts/ci/sea-smoke.ts  (Linux)
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { WEB_FILES } from '../../server/src/static.ts';

/** Node 24 문서의 주입 도구. 저장소 의존성에 넣지 않고 여기서만 받아 쓴다. */
const POSTJECT = 'postject@1.0.0-alpha.6';
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const root = fileURLToPath(new URL('../..', import.meta.url));

/** 저장소 밖에서 만들고 돌려, 실행 파일이 디스크의 파일을 읽으면 실패하게 한다. */
const work = mkdtempSync(join(tmpdir(), 'passknock-sea-'));
const executable = join(work, 'passknock');

async function pack(): Promise<void> {
  const { warnings } = await build({
    absWorkingDir: root,
    entryPoints: ['server/src/main.ts'],
    outfile: join(work, 'main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    logLevel: 'silent',
  });
  // static.ts 의 `import.meta` 는 실행 파일에서 지나지 않는 길이다. 그 밖의 경고는 실패다.
  const unexpected = warnings.filter((w) => !(w.id === 'empty-import-meta' && w.location?.file === 'server/src/static.ts'));
  if (unexpected.length) throw new Error(unexpected.map((w) => `${w.location?.file}: ${w.text}`).join('\n'));

  const config = {
    main: 'main.cjs',
    output: 'sea.blob',
    disableExperimentalSEAWarning: true,
    assets: Object.fromEntries(WEB_FILES.map((file) => [file, join(root, 'server/web', file)])),
  };
  writeFileSync(join(work, 'sea.json'), JSON.stringify(config));
  execFileSync(process.execPath, ['--experimental-sea-config', 'sea.json'], { cwd: work, stdio: 'inherit' });
  copyFileSync(process.execPath, executable);
  execFileSync('pnpm', ['dlx', POSTJECT, executable, 'NODE_SEA_BLOB', join(work, 'sea.blob'), '--sentinel-fuse', FUSE], {
    cwd: root,
    stdio: 'inherit',
  });
}

async function smoke(): Promise<void> {
  const env = {
    PASSKNOCK_PUBLIC_URL: 'https://passknock.example.com',
    PASSKNOCK_DB: join(work, 'passknock.db'),
    PASSKNOCK_PORT: '0',
    // 시작에 필요한 값만 채운다. 제공자에는 로그인할 때 닿는다.
    PASSKNOCK_OIDC_ISSUER: 'https://id.example.com',
    PASSKNOCK_OIDC_CLIENT_ID: 'smoke',
    PASSKNOCK_OIDC_CLIENT_SECRET: 'smoke',
    PASSKNOCK_ALLOWED_USERS: 'smoke',
  };
  const server = spawn(executable, [], { cwd: work, env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 30_000 });
  const exited = once(server, 'exit');
  try {
    let port: string | undefined;
    for await (const line of createInterface({ input: server.stdout })) {
      port = /^listening (\d+)$/.exec(line)?.[1];
      if (port) break;
    }
    if (!port) throw new Error('server did not start');
    for (const path of ['/healthz', '/', '/app.js', '/sw.js', '/app.css', '/manifest.webmanifest', '/icon-192.png']) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      const body = await response.arrayBuffer();
      if (response.status !== 200 || (path !== '/healthz' && body.byteLength === 0)) {
        throw new Error(`${path}: ${response.status}`);
      }
    }
    const issued = execFileSync(executable, ['install-code'], { cwd: work, env, encoding: 'utf8' });
    if (!/^Install code: \S+$/m.test(issued)) throw new Error('install-code printed no code');
  } finally {
    server.kill();
    await exited;
  }
}

try {
  await pack();
  await smoke();
  console.log('sea-smoke: healthz, phone web and install-code from a single executable');
} finally {
  rmSync(work, { recursive: true, force: true });
}
