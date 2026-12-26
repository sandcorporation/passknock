// `docker-compose.auto-update.yml` 을 겹친 설치를 실제 도커와 로컬 레지스트리로 본다.
//   node scripts/ci/update-smoke.ts   (PASSKNOCK_IMAGE 를 주면 그 이미지, 없으면 여기서 굽고 끝에 지운다)
// 새 이미지가 없으면 그대로(index digest 만 다른 것도), 열린 요청이 있거나 서버가 답하지 않으면 그대로, 요청이 끝나면 바뀌고
// healthy 이며 DB 가 남는다. 바꾸기가 실패한 이미지는 다시 해 보지 않고, 다른 새 이미지는 바로 바꾼다.
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const PROJECT = 'passknock-update-smoke';
const OCI_INDEX = 'application/vnd.oci.image.index.v1+json';
/** `docker events` 의 줄. 주기마다 당기고, 서버에 물으면 컨테이너 안에서 명령이 돈다. */
const PULLED = `pull localhost:${REGISTRY.port}/passknock`;
const ASKED = `passknock prepare-update ${PROJECT}-passknock-1`;
/** 설치 폴더. 폴더 이름이 compose 프로젝트 이름이 된다. */
const work = mkdtempSync(join(tmpdir(), 'passknock-update-'));
const install = join(work, PROJECT);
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
/** 여기서 올린 index 와 만든 이미지. `updater` 가 당겨 이 기계에 남는다. */
const made: string[] = [];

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

interface Descriptor {
  mediaType: string;
  digest: string;
  size: number;
  platform?: { os: string; architecture: string };
}

interface Manifest {
  mediaType: string;
  config: Descriptor;
}

interface ImageConfig {
  config: { Labels?: Record<string, string>; Env: string[]; Cmd: string[] };
}

const sha256 = (body: Uint8Array) => `sha256:${createHash('sha256').update(body).digest('hex')}`;

async function registry(path: string, status: number, init: RequestInit = {}): Promise<Response> {
  const url = new URL(path, `http://127.0.0.1:${REGISTRY.port}/v2/passknock/`);
  const response = await fetch(url, { ...init, signal: deadline });
  assert.equal(response.status, status, `${init.method ?? 'GET'} ${url.pathname}`);
  return response;
}

async function read(path: string, accept: string): Promise<{ type: string; body: Buffer<ArrayBuffer> }> {
  const response = await registry(path, 200, { headers: { accept } });
  return { type: response.headers.get('content-type')!, body: Buffer.from(await response.arrayBuffer()) };
}

async function putManifest(reference: string, mediaType: string, body: Buffer<ArrayBuffer>): Promise<void> {
  await registry(`manifests/${reference}`, 201, { method: 'PUT', headers: { 'content-type': mediaType }, body });
}

/** `latest` 로 올린 이미지의 플랫폼 매니페스트. `docker push` 는 저장소에 따라 index 나 매니페스트 하나를 올린다. */
async function platformImage(base: string): Promise<Descriptor> {
  const accept = [
    OCI_INDEX,
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.docker.distribution.manifest.v2+json',
  ].join(', ');
  const { type, body } = await read('manifests/latest', accept);
  const parsed = JSON.parse(body.toString()) as { manifests?: Descriptor[] };
  // index 의 `unknown` 은 attestation 이다.
  if (parsed.manifests) return parsed.manifests.find((entry) => entry.platform?.os !== 'unknown')!;
  const [os, architecture] = docker('image', 'inspect', '--format', '{{.Os}} {{.Architecture}}', base).split(' ');
  return { mediaType: type, digest: sha256(body), size: body.length, platform: { os: os!, architecture: architecture! } };
}

/** `image` 에서 설정만 바꾼 플랫폼 이미지. 레이어와 만든 때는 같다. */
async function reconfigure(image: Descriptor, change: (config: ImageConfig['config']) => void): Promise<Descriptor> {
  const manifest = JSON.parse((await read(`manifests/${image.digest}`, image.mediaType)).body.toString()) as Manifest;
  const config = JSON.parse((await read(`blobs/${manifest.config.digest}`, '*/*')).body.toString()) as ImageConfig;
  change(config.config);
  const blob = Buffer.from(JSON.stringify(config));
  const upload = await registry('blobs/uploads/', 202, { method: 'POST' });
  const location = new URL(upload.headers.get('location')!, upload.url);
  location.searchParams.set('digest', sha256(blob));
  await registry(location.href, 201, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: blob });
  const body = Buffer.from(
    JSON.stringify({ ...manifest, config: { ...manifest.config, digest: sha256(blob), size: blob.length } }),
  );
  await putManifest(sha256(body), manifest.mediaType, body);
  made.push(sha256(blob));
  return { ...image, digest: sha256(body), size: body.length };
}

/**
 * `image` 하나를 가리키는 index 를 `latest` 로 올린다. 이 기계의 태그는 그대로라 `updater` 가 당겨야 안다.
 * 같은 `image` 를 `revision` 만 달리 올리면 index digest 만 다르고 플랫폼 이미지는 같다.
 */
async function publish(revision: string, image: Descriptor): Promise<void> {
  const body = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: OCI_INDEX,
      manifests: [image],
      annotations: { 'passknock.update-smoke': revision },
    }),
  );
  await putManifest('latest', OCI_INDEX, body);
  made.push(sha256(body));
}

/** `mark` 뒤에 올린 것의 판단까지 끝났다: 올리기 전에 시작했을 수 있는 당기기, 새로 당기기, 그다음 주기의 당기기. */
async function judged(events: ReturnType<typeof follow>, mark: number): Promise<void> {
  let from = mark;
  for (let pull = 0; pull < 3; pull += 1) from = events.lines.indexOf(await events.next(PULLED, from), from) + 1;
}

const asked = (events: ReturnType<typeof follow>, mark: number) =>
  events.lines.slice(mark).filter((line) => line.includes(ASKED)).length;

/** `broken` 은 없는 외부 네트워크를 가리킨다. `up` 이 도는 컨테이너를 건드리기 전에 실패한다. */
function writeOverride({ broken = false } = {}): void {
  // Tailscale 은 로그인이 필요해 겹친 설정만 두고 컨테이너는 가만히 있게 한다. 닫힌 포트는 시험에만 다시 연다.
  const lines = ['services:', '  passknock:', '    ports:', '      - "127.0.0.1:18081:8080"'];
  if (broken) lines.push('    networks: [default, missing]');
  lines.push('  tailscale:', '    entrypoint: ["sleep", "infinity"]');
  if (broken) lines.push('networks:', '  missing:', '    external: true', `    name: ${PROJECT}-missing`);
  writeFileSync(join(install, 'docker-compose.smoke.yml'), `${lines.join('\n')}\n`);
}

/** 설치 폴더와 레지스트리를 만들고 `latest` 로 올린 플랫폼 이미지를 돌려준다. */
async function prepare(base: string): Promise<Descriptor> {
  mkdirSync(install);
  for (const path of [...FILES, 'tailscale', 'auto-update']) cpSync(join(root, path), join(install, path), { recursive: true });
  writeOverride();
  writeEnv([...FILES, 'docker-compose.smoke.yml']);

  docker('run', '-d', '--name', REGISTRY.name, '-p', `127.0.0.1:${REGISTRY.port}:5000`, REGISTRY.image);
  const registry = follow(['logs', '-f', REGISTRY.name]);
  await registry.next('listening on');
  registry.child.kill();

  docker('tag', base, `${IMAGE}:latest`);
  docker('push', '-q', `${IMAGE}:latest`);
  const image = await platformImage(base);
  // 운영의 이미지처럼 index 로 당겨 띄운다.
  await publish('first', image);
  docker('pull', '-q', `${IMAGE}:latest`);
  return image;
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

async function smoke(image: Descriptor): Promise<void> {
  compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '90');
  const first = containerId('passknock');
  const others = () => [containerId('tailscale'), containerId('updater')];
  const before = others();
  const updater = follow(['compose', 'logs', '-f', '--no-log-prefix', 'updater']);
  const events = follow([
    'events', '--since', String(Math.floor(Date.now() / 1000)),
    '--filter', 'type=image', '--filter', 'type=container', '--filter', 'event=pull', '--filter', 'event=exec_create',
    '--format', '{{.Action}} {{.Actor.Attributes.name}}',
  ]);

  await updater.next('up to date');
  assert.equal(containerId('passknock'), first, 'recreated without a new image');

  // index digest 만 다르고 플랫폼 이미지는 같은 새 `latest`
  let asks = events.mark();
  let mark = updater.mark();
  await publish('attestation', image);
  await judged(events, asks);
  assert.equal(asked(events, asks), 0, `asked the server about the same image:\n${updater.lines.slice(mark).join('\n')}`);
  assert.deepEqual(updater.lines.slice(mark), [], 'updater said something about the same image');
  assert.equal(containerId('passknock'), first, 'recreated for the same image');

  // 서버에 묻지 않았으니 새 요청을 바로 받는다(물었으면 60초 동안 거절한다).
  const holder = follow(clientArgs('open'));
  const opened = JSON.parse(await holder.next('"state"')) as Reply;
  assert.equal(opened.state.status, 'pending');
  mark = updater.mark();
  await publish('next', await reconfigure(image, (config) => (config.Labels = { ...config.Labels, 'passknock.update-smoke': 'next' })));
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

  // 바꾸기가 실패한다
  writeOverride({ broken: true });
  asks = events.mark();
  mark = updater.mark();
  await publish('failing', await reconfigure(image, (config) => config.Env.push('PASSKNOCK_SMOKE=failing')));
  const failed = await updater.next('was not replaced', mark);
  assert.match(failed, /again in about 10 minutes.*docker compose restart updater/);
  await judged(events, events.mark());
  assert.equal(asked(events, asks), 1, 'asked again for the image that failed');
  assert.deepEqual(updater.lines.slice(mark), [failed], 'repeated a line while waiting');
  assert.equal(containerId('passknock'), second, 'replaced by a failing update');

  // 다른 새 이미지는 기다리지 않고 바꾼다.
  writeOverride();
  mark = updater.mark();
  await publish('final', await reconfigure(image, (config) => config.Cmd.splice(1, 0, '--no-warnings')));
  await updater.next('replaced passknock', mark);
  const third = containerId('passknock');
  assert.notEqual(third, second);
  assert.match(inspect('{{json .Config.Cmd}}', third), /--no-warnings/);
  await updater.next('up to date', mark);

  // 이미지 안의 명령: `ready` 라고 답한 서버는 새 요청을 잠시 받지 않는다.
  assert.match(compose('exec', '-T', 'passknock', 'passknock', 'prepare-update'), /^ready:/);
  const refused = JSON.parse(run('docker', clientArgs('ask', JSON.stringify(opened.agent)))) as Reply;
  assert.match(refused.state.error ?? '', /server is updating/);

  // 호스트에서 다시 `up` 해도 `updater` 가 띄운 컨테이너를 그대로 둔다. containerd 저장소에서는 호스트의 compose 가 옛 판이면 어긋난다(README).
  compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '60');
  assert.equal(containerId('passknock'), third, 'host up recreated passknock');
  assert.deepEqual(others(), before, 'host up recreated another service');

  updater.child.kill();
  compose('stop', 'updater');
  assert.equal(inspect('{{.State.ExitCode}}', before[1]!), '0', 'updater did not exit on stop');

  // 끄기
  writeEnv(['docker-compose.yml', 'docker-compose.tailscale.yml', 'docker-compose.smoke.yml']);
  compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '60', '--remove-orphans');
  assert.equal(docker('ps', '-aq', '--filter', `id=${before[1]}`), '', 'updater still there');
  assert.equal(containerId('passknock'), third, 'turning updates off recreated passknock');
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
  attempt(['compose', 'down', '-v', '--remove-orphans'], install);
  attempt(['rm', '-fv', REGISTRY.name]);
  attempt(['image', 'rm', `${IMAGE}:latest`]);
  // containerd 저장소는 ID 가, overlay2 는 `저장소@digest` 가 index 를 가리킨다.
  for (const digest of made) {
    attempt(['image', 'rm', `${IMAGE}@${digest}`]);
    attempt(['image', 'rm', digest]);
  }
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
  const status = run('docker', ['info', '--format', '{{.Driver}} {{json .DriverStatus}}'], root);
  const store = status.includes('io.containerd.snapshotter') ? 'containerd' : status.split(' ')[0];
  console.log(`update-smoke: image store ${store}, server ${run('docker', ['version', '--format', '{{.Server.Version}}'], root)}`);
  await smoke(await prepare(base));
  console.log(
    `update-smoke (${store}): unchanged without a new image or with a new index for the same image, while a request is open ` +
      'and without an answer; replaced after it ended, healthy, database kept, other services untouched; a failed replacement ' +
      'is not repeated and another image replaces it at once; host up and turning updates off keep the container',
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
