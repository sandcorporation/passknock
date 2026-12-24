// `docker-compose.auto-update.yml` 을 겹친 설치를 실제 도커와 로컬 레지스트리로 본다.
//   node scripts/ci/update-smoke.ts   (PASSKNOCK_IMAGE 를 주면 그 이미지, 없으면 여기서 굽고 끝에 지운다)
// 새 이미지가 없으면 그대로, 열린 요청이 있거나 서버가 답하지 않으면 그대로, 요청이 끝나면 바뀌고 healthy 이며 DB 가 남는다.
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const REGISTRY = {
  name: 'passknock-update-smoke-registry',
  image: 'registry:3@sha256:b16f50434f3fc0f545c4b340b166b0d80f229c027859729bff1407396d006586',
  port: 15055,
};
const IMAGE = `localhost:${REGISTRY.port}/passknock`;
const PUBLIC_URL = 'http://localhost:18081';
/** 설치 폴더. 폴더 이름이 compose 프로젝트 이름이 된다. */
const work = mkdtempSync(join(tmpdir(), 'passknock-update-'));
const install = join(work, 'passknock-update-smoke');
const FILES = ['docker-compose.yml', 'docker-compose.tailscale.yml', 'docker-compose.auto-update.yml'];

/** 셸의 값이 `.env` 를 덮지 않게 뺀다. */
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PASSKNOCK|COMPOSE)_/.test(name)));
/** 오지 않는 줄을 영원히 기다리지 않게 한다. 기다림은 모두 사건이다. */
const deadline = AbortSignal.timeout(240_000);

const run = (command: string, args: string[], cwd = install): string =>
  execFileSync(command, args, { cwd, env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const docker = (...args: string[]) => run('docker', args);
const compose = (...args: string[]) => docker('compose', ...args);
const containerId = (service: string) => compose('ps', '-q', service);
const inspect = (format: string, id: string) => docker('inspect', '--format', format, id);

const children = new Set<ChildProcess>();

/** 자식의 출력 줄. `next` 는 `from` 번째부터 `text` 가 든 줄을 기다린다. */
function follow(args: string[]) {
  const child = spawn('docker', args, { cwd: install, env, stdio: ['pipe', 'pipe', 'pipe'], signal: deadline });
  children.add(child);
  child.on('error', () => {});
  const lines: string[] = [];
  const waiting = new Set<() => void>();
  let ended = 0;
  const readers: Interface[] = [child.stdout, child.stderr].map((input) => createInterface({ input }));
  for (const reader of readers) {
    reader.on('line', (line) => {
      lines.push(line);
      for (const check of waiting) check();
    });
    reader.on('close', () => {
      ended += 1;
      for (const check of waiting) check();
    });
  }
  const next = (text: string, from = 0) =>
    new Promise<string>((resolve, reject) => {
      const check = () => {
        const found = lines.slice(from).find((line) => line.includes(text));
        if (found === undefined && ended < readers.length) return;
        waiting.delete(check);
        if (found === undefined) reject(new Error(`no line "${text}" in:\n${lines.join('\n')}`));
        else resolve(found);
      };
      waiting.add(check);
      check();
    });
  return { child, lines, next, mark: () => lines.length };
}

/** 컨테이너 안에서 서버의 바깥 길(확장 소켓, MCP)을 두드린다. `open` 은 요청을 열어 두고 한 줄을 받으면 취소한다. */
const CLIENT = `
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { deviceIdOf, generateSigningKey, sign, socketAuthBytes } from '@passknock/protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WebSocket } from 'ws';
import { createAgentToken } from './src/auth.ts';
import { Database } from './src/db.ts';

const [mode, saved] = process.argv.slice(1);
const local = '127.0.0.1:' + process.env.PASSKNOCK_PORT;
const db = new Database(process.env.PASSKNOCK_DB);
const agent = saved ? JSON.parse(saved) : createAgentToken(db, 'update-smoke', Date.now());
const keys = await generateSigningKey();
const deviceId = await deviceIdOf(keys.publicKey);
if (mode === 'open') await db.addDevice('extension', keys.publicKey, Date.now());
db.close();

const client = new Client({ name: 'update-smoke', version: '0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://' + local + '/mcp'), {
  requestInit: { headers: { authorization: 'Bearer ' + agent.token } },
}));
const call = async (name, args) => {
  const result = await client.callTool({ name, arguments: args });
  return result.isError ? { error: result.content[0].text } : result.structuredContent;
};

let socket;
if (mode === 'open') {
  socket = new WebSocket('ws://' + local + '/extension');
  await new Promise((resolve, reject) => {
    socket.on('error', reject);
    socket.on('message', async (data) => {
      const message = JSON.parse(data);
      if (message.type === 'ready') resolve();
      if (message.type !== 'challenge') return;
      const signature = await sign(keys.privateKey, socketAuthBytes(process.env.PASSKNOCK_PUBLIC_URL, message.nonce));
      socket.send(JSON.stringify({ v: 1, type: 'auth', deviceId, signature, holding: [] }));
    });
  });
}
const state = await call('request_login', { url: 'https://login.example.com/' });
console.log(JSON.stringify({ agent, state }));
if (mode === 'open') {
  const lines = createInterface({ input: process.stdin });
  await once(lines, 'line');
  console.log(JSON.stringify({ state: await call('cancel_login', { id: state.id }) }));
  lines.close();
  socket.close();
}
await client.close();
`;

interface Reply {
  agent: { id: string; token: string };
  state: { status?: string; error?: string };
}

const clientArgs = (...args: string[]) => [
  'compose', 'exec', '-T', '-w', '/app/server', 'passknock', 'node', '--input-type=module', '-e', CLIENT, '--', ...args,
];

const inApp = (script: string) =>
  compose('exec', '-T', '-w', '/app/server', 'passknock', 'node', '--input-type=module', '-e', script);

/** 태그만 옮긴다. 이 기계의 태그는 그대로라 `updater` 가 당겨야 새 이미지를 안다. */
async function publishNext(): Promise<void> {
  const manifests = `http://127.0.0.1:${REGISTRY.port}/v2/passknock/manifests`;
  const accept = [
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.docker.distribution.manifest.v2+json',
  ].join(', ');
  const found = await fetch(`${manifests}/next`, { headers: { accept }, signal: deadline });
  assert.equal(found.status, 200);
  const put = await fetch(`${manifests}/latest`, {
    method: 'PUT',
    headers: { 'content-type': found.headers.get('content-type')! },
    body: await found.arrayBuffer(),
    signal: deadline,
  });
  assert.equal(put.status, 201);
}

async function prepare(base: string): Promise<void> {
  mkdirSync(install);
  for (const path of [...FILES, 'tailscale', 'auto-update']) cpSync(join(root, path), join(install, path), { recursive: true });
  // Tailscale 은 로그인이 필요해 겹친 설정만 두고 컨테이너는 가만히 있게 한다. 닫힌 포트는 시험에만 다시 연다.
  writeFileSync(
    join(install, 'docker-compose.smoke.yml'),
    'services:\n  passknock:\n    ports:\n      - "127.0.0.1:18081:8080"\n  tailscale:\n    entrypoint: ["sleep", "infinity"]\n',
  );
  writeEnv([...FILES, 'docker-compose.smoke.yml']);

  docker('run', '-d', '--name', REGISTRY.name, '-p', `127.0.0.1:${REGISTRY.port}:5000`, REGISTRY.image);
  const registry = follow(['logs', '-f', REGISTRY.name]);
  await registry.next('listening on');
  registry.child.kill();

  docker('tag', base, `${IMAGE}:latest`);
  docker('push', '-q', `${IMAGE}:latest`);
  const container = docker('create', base);
  docker('commit', '--change', 'LABEL passknock.update-smoke=next', container, `${IMAGE}:next`);
  docker('rm', '-v', container);
  docker('push', '-q', `${IMAGE}:next`);
}

function writeEnv(files: string[]): void {
  writeFileSync(
    join(install, '.env'),
    [
      `COMPOSE_FILE=${files.join(':')}`,
      `PASSKNOCK_IMAGE=${IMAGE}:latest`,
      `PASSKNOCK_PUBLIC_URL=${PUBLIC_URL}`,
      'PASSKNOCK_UPDATE_INTERVAL=1',
      '',
    ].join('\n'),
  );
}

async function smoke(): Promise<void> {
  compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '90');
  const first = containerId('passknock');
  const others = () => [containerId('tailscale'), containerId('updater')];
  const before = others();
  const updater = follow(['compose', 'logs', '-f', '--no-log-prefix', 'updater']);

  await updater.next('up to date');
  assert.equal(containerId('passknock'), first, 'recreated without a new image');

  const holder = follow(clientArgs('open'));
  const opened = JSON.parse(await holder.next('"state"')) as Reply;
  assert.equal(opened.state.status, 'pending');
  let mark = updater.mark();
  await publishNext();
  await updater.next('a login request is open', mark);
  assert.equal(containerId('passknock'), first, 'replaced while a request was open');

  // 답을 못 받게 소켓을 치웠다가 돌려놓는다.
  compose('exec', '-T', 'passknock', 'sh', '-c', 'cd /tmp && for f in passknock-*.sock; do mv "$f" "$f.away"; done');
  mark = updater.mark();
  await updater.next('did not answer', mark);
  assert.equal(containerId('passknock'), first, 'replaced without an answer');
  compose('exec', '-T', 'passknock', 'sh', '-c', 'cd /tmp && for f in *.away; do mv "$f" "${f%.away}"; done');
  await updater.next('a login request is open', updater.mark());

  mark = updater.mark();
  holder.child.stdin.end('end\n');
  await updater.next('replaced passknock', mark);
  const second = containerId('passknock');
  assert.notEqual(second, first);
  assert.equal(inspect('{{.State.Health.Status}}', second), 'healthy');
  assert.equal(inspect('{{index .Config.Labels "passknock.update-smoke"}}', second), 'next');
  const known = `import { Database } from './src/db.ts'; const db = new Database(process.env.PASSKNOCK_DB); console.log(db.agentName('${opened.agent.id}')); db.close();`;
  assert.equal(inApp(known), 'update-smoke', 'database lost');
  assert.deepEqual(others(), before, 'another service changed');
  await updater.next('up to date', mark);

  // 이미지 안의 명령: `ready` 라고 답한 서버는 새 요청을 잠시 받지 않는다.
  assert.match(compose('exec', '-T', 'passknock', 'passknock', 'prepare-update'), /^ready:/);
  const refused = JSON.parse(run('docker', clientArgs('ask', JSON.stringify(opened.agent)))) as Reply;
  assert.match(refused.state.error ?? '', /server is updating/);

  // 호스트에서 다시 `up` 해도 `updater` 가 띄운 컨테이너를 그대로 둔다.
  compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '60');
  assert.equal(containerId('passknock'), second, 'host up recreated passknock');
  assert.deepEqual(others(), before, 'host up recreated another service');

  updater.child.kill();
  compose('stop', 'updater');
  assert.equal(inspect('{{.State.ExitCode}}', before[1]!), '0', 'updater did not exit on stop');

  // 끄기
  writeEnv(['docker-compose.yml', 'docker-compose.tailscale.yml', 'docker-compose.smoke.yml']);
  compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '60', '--remove-orphans');
  assert.equal(docker('ps', '-aq', '--filter', `id=${before[1]}`), '', 'updater still there');
  assert.equal(containerId('passknock'), second, 'turning updates off recreated passknock');
}

/** 여기서 만든 것만 지운다. */
function cleanup(built: string | undefined): void {
  const attempt = (args: string[], cwd = root) => {
    try {
      execFileSync('docker', args, { cwd, env, stdio: 'ignore', timeout: 60_000 });
    } catch {
      // 만들기 전에 멈췄으면 없다.
    }
  };
  for (const child of children) child.kill();
  const next = (() => {
    try {
      return execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', `${IMAGE}:next`], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return undefined;
    }
  })();
  attempt(['compose', 'down', '-v', '--remove-orphans'], install);
  attempt(['rm', '-fv', REGISTRY.name]);
  attempt(['image', 'rm', `${IMAGE}:latest`, `${IMAGE}:next`]);
  if (next) attempt(['image', 'rm', next]);
  if (built) attempt(['image', 'rm', built]);
  rmSync(work, { recursive: true, force: true });
}

let built: string | undefined;
try {
  let base = process.env.PASSKNOCK_IMAGE;
  if (!base) {
    base = built = 'passknock:update-smoke';
    execFileSync('docker', ['build', '-q', '-t', base, '.'], { cwd: root, env, stdio: 'inherit', timeout: 240_000 });
  }
  await prepare(base);
  await smoke();
  console.log(
    'update-smoke: unchanged without a new image, while a request is open and without an answer; replaced after it ended, ' +
      'healthy, database kept, other services untouched, host up and turning updates off keep the container',
  );
} catch (error) {
  try {
    console.error(run('docker', ['compose', 'logs', '--no-color']));
  } catch {
    // 띄우기 전에 멈췄다.
  }
  throw error;
} finally {
  cleanup(built);
}
