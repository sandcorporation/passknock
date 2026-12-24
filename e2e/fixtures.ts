import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  chromium,
  devices,
  expect,
  test as base,
  type BrowserContext,
  type CDPSession,
  type Page,
  type Worker,
} from '@playwright/test';
import { deviceIdOf } from '@passknock/protocol';
import { ko, textsFor } from '@passknock/protocol/texts';
import { startFakeOidc } from '../server/test/fake-oidc.ts';
import { deviceKeyOf, matchAndApprove, openSettings, registerPhone, startPairing, type BrowserDevice } from './devices.ts';
import { RELEASE_EXTENSION, startReleaseServer } from './release.ts';
import { startServer, type ServerProcess } from './server-process.ts';
import { startSite, type Site } from './site/server.ts';

const EXTENSION = fileURLToPath(new URL('../extension/dist', import.meta.url));
/** 시간당 10건 제한에 닿기 전에 서버를 다시 띄운다. 시험 하나가 이보다 많이 만들지 않는다. */
const OPENED_PER_SERVER = 5;

export interface LoginState {
  id: string;
  status: string;
  reason?: string;
}

interface Rig {
  server: ServerProcess;
  site: Site;
  databasePath: string;
  /** 첫 휴대폰이 쓴 설치 코드 */
  installCode: string;
  /** 첫 휴대폰 화면에서 만든 에이전트 토큰 */
  token: string;
  /** MCP 서버가 에이전트에게 준 응답 원문 */
  transcript: string[];
  /** 확장이 올라간 브라우저. 여기에 연 탭이 AI 탭이다. */
  context: BrowserContext;
  /** 확장의 서비스 워커 */
  extension: Worker;
  phone: Page;
  keys: { phone: BrowserDevice; extension: BrowserDevice };
  /** 저장소가 빈 새 휴대폰 화면 */
  newPhone(device?: (typeof devices)[string]): Promise<Page>;
  /** MCP 도구를 부르고 구조화된 결과를 준다. */
  mcp(tool: string, args: Record<string, string>): Promise<LoginState>;
  /** 서버를 다시 띄우고 확장이 스스로 붙을 때까지. `changes` 는 바꿀 환경변수다. */
  restart(changes?: Record<string, string>): Promise<void>;
  /** 지금 서버가 확장에 보낸 요청의 수 */
  opened(): number;
}

export interface Stack extends Rig {
  /** 이 시험만 쓰는 호스트의 로그인 주소. 쉬기와 확인한 호스트가 시험끼리 섞이지 않는다. */
  address(subdomain?: string): { url: string; host: string; domain: string };
}

export async function connectAgent(serverUrl: string, token: string, transcript?: string[]) {
  const client = new Client({ name: 'e2e', version: '0' });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', serverUrl), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      transcript?.push(`${JSON.stringify([...response.headers])}\n${await response.clone().text()}`);
      return response;
    },
  });
  await client.connect(transport);
  return client;
}

/** 휴대폰 화면에서 에이전트 토큰을 만들고 대기 탭으로 돌아온다. */
export async function createToken(phone: Page, name: string, texts = ko): Promise<string> {
  await phone.getByRole('button', { name: texts.html.tokens }).click();
  await phone.getByLabel(texts.agentName).fill(name);
  await phone.getByRole('button', { name: texts.create }).click();
  const token = await phone.getByLabel(texts.token, { exact: true }).inputValue();
  await phone.getByRole('button', { name: texts.html.pending }).click();
  return token;
}

/**
 * 확장이 다시 붙기 전에 두는 타이머를 붙잡아 둔다. 부를 함수 이름(연결의 `open`, 묶으면 번호가 붙는다)으로 가린다.
 * 로그인 흐름에도 같은 길이의 타이머가 있어 시간으로는 가릴 수 없다.
 * 돌려준 함수는 원래대로 되돌리고, 붙잡은 다시 붙기를 바로 부른다. 서버가 뜬 뒤에 한 번만 붙어
 * 실패가 쌓인 웹소켓을 크롬이 늦추지 않는다. `keep` 이면 그다음 다시 붙기도 붙잡는다.
 */
export async function holdReconnect(extension: Worker): Promise<(keep?: boolean) => Promise<void>> {
  await extension.evaluate(() => {
    const real = globalThis.setTimeout;
    const held: (() => void)[] = [];
    let arrived = () => {};
    const holding = (run: () => void, ms?: number) => {
      if (!/^open\d*$/.test(run.name)) return real(run, ms);
      held.push(run);
      arrived();
    };
    Object.assign(globalThis, {
      setTimeout: holding,
      releaseReconnect: async (keep: boolean) => {
        while (!held.length) await new Promise<void>((resolve) => (arrived = resolve));
        if (!keep) globalThis.setTimeout = real;
        held.shift()!();
      },
    });
  });
  return (keep = false) =>
    extension.evaluate((again) => (globalThis as unknown as { releaseReconnect(keep: boolean): Promise<void> }).releaseReconnect(again), keep);
}

interface RigOptions {
  ignoreDefaultArgs?: string[];
  /** 압축을 푼 확장의 폴더 */
  extensionPath?: string;
  serve?: (databasePath: string, env: Record<string, string>) => Promise<ServerProcess>;
  env?: Record<string, string>;
  /** 거짓이면 OIDC 설정이 없는 서버다. */
  oidc?: boolean;
  /** 휴대폰과 확장 브라우저의 언어 */
  locale?: string;
}

/** 서버, 로그인 사이트, 확장을 올린 브라우저, 첫 휴대폰. 등록과 페어링은 화면으로 한다. */
async function withRig(
  use: (rig: Rig) => Promise<void>,
  { ignoreDefaultArgs = [], extensionPath = EXTENSION, serve = startServer, env = {}, oidc: withOidc = true, locale = 'ko-KR' }: RigOptions = {},
): Promise<void> {
  const texts = textsFor(locale);
  const directory = await mkdtemp(join(tmpdir(), 'passknock-e2e-'));
  const databasePath = join(directory, 'passknock.db');
  const site = await startSite();
  const oidc = withOidc ? await startFakeOidc() : undefined;
  // 없는 서버는 빈 값을 준다. 시험을 돌리는 셸의 값이 새어 들지 않는다.
  const server = await serve(databasePath, {
    ...env,
    PASSKNOCK_OIDC_ISSUER: oidc?.issuer ?? '',
    PASSKNOCK_OIDC_CLIENT_ID: oidc?.clientId ?? '',
    PASSKNOCK_OIDC_CLIENT_SECRET: oidc?.clientSecret ?? '',
    PASSKNOCK_ALLOWED_USERS: oidc?.user.sub ?? '',
  });
  const context = await chromium.launchPersistentContext(join(directory, 'profile'), {
    channel: 'chromium',
    locale,
    ignoreDefaultArgs,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  const phoneBrowser = await chromium.launch();
  const extension = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const newPhone = async (device = devices['Pixel 7']) => (await phoneBrowser.newContext({ ...device, locale })).newPage();
  const phone = await newPhone();

  // 첫 휴대폰은 화면에서 서버가 낸 설치 코드로 등록한다. OIDC 서버면 로그인부터 한다.
  // 지금 릴리스의 이미지는 앞의 글로 낸다.
  const installCode = /(?:설치 코드|Install code): (\S+)/.exec(server.logs.join('\n'))![1]!;
  await registerPhone(phone, server.url, installCode, withOidc, texts);
  const settings = await context.newPage();
  await openSettings(extension, settings);
  await startPairing(settings, server.url, texts);
  await matchAndApprove(settings, phone, texts);
  await expect(settings.getByText(texts.paired(server.url))).toBeVisible();
  await settings.close();
  const keys = { phone: await deviceKeyOf(phone), extension: await deviceKeyOf(extension) };
  const connected = `extension connected ${await deviceIdOf(keys.extension.publicKey)}`;
  await server.logged(connected);

  const token = await createToken(phone, 'e2e-agent', texts);
  const transcript: string[] = [];
  const agent = await connectAgent(server.url, token, transcript);
  let opened = 0;
  await use({
    server,
    site,
    databasePath,
    installCode,
    token,
    transcript,
    context,
    extension,
    phone,
    keys,
    newPhone,
    async mcp(tool, args) {
      const result = await agent.callTool({ name: tool, arguments: args });
      const state = result.structuredContent as LoginState;
      if (tool === 'request_login' && state.status === 'pending') opened++;
      return state;
    },
    async restart(changes) {
      const from = server.logs.length;
      const reconnect = await holdReconnect(extension);
      await server.restart(changes);
      opened = 0;
      await reconnect();
      await server.logged(connected, from);
    },
    opened: () => opened,
  });

  await agent.close();
  await phoneBrowser.close();
  await context.close();
  await server.stop();
  await site.close();
  await oidc?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export interface Authenticator {
  /** 지문을 댄 일. 패스키를 만든 것(`create`)과 읽은 것(`get`) */
  touches: string[];
  /** 거짓이면 지문 창이 취소된 것처럼 끝난다. */
  verify(ok: boolean): Promise<void>;
  /** 거짓이면 손가락을 대지 않아 지문 창이 떠 있다. */
  touching(on: boolean): Promise<void>;
  remove(): Promise<void>;
}

/** 휴대폰 화면에 플랫폼 가상 인증기를 붙인다. */
export async function addAuthenticator(phone: Page, hasPrf: boolean): Promise<Authenticator> {
  const cdp: CDPSession = await phone.context().newCDPSession(phone);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf,
    },
  });
  const touches: string[] = [];
  cdp.on('WebAuthn.credentialAdded', () => touches.push('create'));
  cdp.on('WebAuthn.credentialAsserted', () => touches.push('get'));
  return {
    touches,
    async verify(isUserVerified) {
      await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified });
    },
    async touching(enabled) {
      await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled });
    },
    async remove() {
      await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
      await cdp.detach();
    },
  };
}

/** 시험 하나가 쓰는 주소를 붙이고, 끝나면 그 시험이 만든 요청을 거둔다. */
async function withStack(rig: Rig, use: (stack: Stack) => Promise<void>): Promise<void> {
  if (rig.opened() >= OPENED_PER_SERVER) await rig.restart();
  const label = `t-${randomUUID().slice(0, 8)}`;
  const made: string[] = [];
  await use({
    ...rig,
    address(subdomain = 'login') {
      const url = new URL('/a/', rig.site.origin(`${subdomain}.${label}.localhost`));
      return { url: url.href, host: url.host, domain: `${label}.localhost` };
    },
    async mcp(tool, args) {
      const state = await rig.mcp(tool, args);
      if (tool === 'request_login') made.push(state.id);
      return state;
    },
  });
  // 열린 요청이 남으면 다음 시험이 busy 가 된다.
  for (const id of made) await rig.mcp('cancel_login', { id });
}

interface Fixtures {
  stack: Stack;
  freshStack: Stack;
  /** 형식 0 까지만 받는다고 알리는 서버 */
  outdatedStack: Stack;
  /** 지금 릴리스의 서버 이미지와 새 확장 */
  releaseServerStack: Stack;
  /** 지금 릴리스의 확장 zip 과 새 서버 */
  releaseExtensionStack: Stack;
  soloStack: Stack;
  /** `soloStack` 과 같되 영어 브라우저 */
  englishStack: Stack;
  cachingStack: Stack;
  /** 가상 인증기의 PRF */
  hasPrf: boolean;
  authenticator: Authenticator;
}

export const test = base.extend<Fixtures, { rig: Rig }>({
  rig: [
    // Playwright 는 첫 인자가 객체 분해 꼴이어야 한다.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => withRig(use),
    { scope: 'worker', timeout: 10_000 },
  ],

  stack: async ({ rig }, use) => withStack(rig, use),

  hasPrf: true,

  /** 휴대폰 화면은 시험끼리 함께 써, 끝나면 인증기와 저장값을 치운다. */
  authenticator: async ({ stack, hasPrf }, use) => {
    const { phone } = stack;
    const added = await addAuthenticator(phone, hasPrf);
    await use(added);
    await added.remove();
    await phone.evaluate(
      () =>
        new Promise((resolve) => {
          indexedDB.deleteDatabase('passknock-saved').onsuccess = resolve;
        }),
    );
  },

  /** 휴대폰 목록이나 페어링을 어지럽히는 시험은 제 것을 따로 띄운다. */
  freshStack: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => withRig((rig) => withStack(rig, use)),
    { timeout: 10_000 },
  ],

  /** OIDC 설정이 없는 서버. 시험마다 따로 띄운다. */
  soloStack: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => withRig((rig) => withStack(rig, use), { oidc: false }),
    { timeout: 10_000 },
  ],

  englishStack: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => withRig((rig) => withStack(rig, use), { oidc: false, locale: 'en-US' }),
    { timeout: 10_000 },
  ],

  /**
   * 뒤로 가기 캐시를 켠 브라우저. Playwright 는 끄지만 사용자의 크롬은 켜 두어,
   * 넘어간 문서에 넣은 호출이 답 없이 매달린다.
   */
  cachingStack: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) =>
      withRig((rig) => withStack(rig, use), { ignoreDefaultArgs: ['--disable-back-forward-cache'] }),
    { timeout: 10_000 },
  ],

  outdatedStack: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => withRig((rig) => withStack(rig, use), { env: { E2E_SERVER_MAX_FORMAT: '0' } }),
    { timeout: 10_000 },
  ],

  releaseServerStack: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => withRig((rig) => withStack(rig, use), { serve: startReleaseServer }),
    { timeout: 10_000 },
  ],

  releaseExtensionStack: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => withRig((rig) => withStack(rig, use), { extensionPath: RELEASE_EXTENSION }),
    { timeout: 10_000 },
  ],
});

export { expect };
