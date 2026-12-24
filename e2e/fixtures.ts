import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { chromium, devices, expect, test as base, type BrowserContext, type Page } from '@playwright/test';
import { deviceIdOf } from '@passknock/protocol';
import { Database } from '@passknock/server/db';
import { startFakeOidc } from '../server/test/fake-oidc.ts';
import { deviceKeyOf, pin, type BrowserDevice } from './devices.ts';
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
  /** 확장이 올라간 브라우저. 여기에 연 탭이 AI 탭이다. */
  context: BrowserContext;
  phone: Page;
  keys: { phone: BrowserDevice; extension: BrowserDevice };
  /** MCP 도구를 부르고 구조화된 결과를 준다. */
  mcp(tool: string, args: Record<string, string>): Promise<LoginState>;
  /** 서버를 다시 띄우고 확장이 스스로 붙을 때까지 */
  restart(): Promise<void>;
  /** 지금 서버가 확장에 보낸 요청의 수 */
  opened(): number;
}

export interface Stack extends Rig {
  /** 이 시험만 쓰는 호스트의 로그인 주소. 쉬기와 확인한 호스트가 시험끼리 섞이지 않는다. */
  address(subdomain?: string): { url: string; host: string; domain: string };
}

export async function connectAgent(serverUrl: string, token: string) {
  const client = new Client({ name: 'e2e', version: '0' });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', serverUrl), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

/** 휴대폰 화면에서 에이전트 토큰을 만들고 대기 탭으로 돌아온다. */
export async function createToken(phone: Page, name: string): Promise<string> {
  await phone.getByRole('button', { name: '토큰' }).click();
  await phone.getByLabel('에이전트 이름').fill(name);
  await phone.getByRole('button', { name: '만들기' }).click();
  const token = await phone.getByLabel('토큰', { exact: true }).inputValue();
  await phone.getByRole('button', { name: '대기' }).click();
  return token;
}

export const test = base.extend<{ stack: Stack }, { rig: Rig }>({
  rig: [
    // Playwright 는 첫 인자가 객체 분해 꼴이어야 한다.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const directory = await mkdtemp(join(tmpdir(), 'passknock-e2e-'));
      const databasePath = join(directory, 'passknock.db');
      const site = await startSite();
      const oidc = await startFakeOidc();
      const server = await startServer(databasePath, {
        PASSKNOCK_OIDC_ISSUER: oidc.issuer,
        PASSKNOCK_OIDC_CLIENT_ID: oidc.clientId,
        PASSKNOCK_OIDC_CLIENT_SECRET: oidc.clientSecret,
        PASSKNOCK_ALLOWED_USERS: oidc.user.sub,
      });
      const context = await chromium.launchPersistentContext(join(directory, 'profile'), {
        channel: 'chromium',
        args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
      });
      const phoneBrowser = await chromium.launch();
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      const phone = await (await phoneBrowser.newContext(devices['Pixel 7'])).newPage();

      // 첫 휴대폰은 화면에서 로그인하고 서버가 낸 설치 코드로 등록한다.
      const installCode = /설치 코드: (\S+)/.exec(server.logs.join('\n'))![1]!;
      await phone.goto(server.url);
      await phone.getByRole('button', { name: '로그인' }).click();
      await phone.getByLabel('설치 코드').fill(installCode);
      await phone.getByRole('button', { name: '등록' }).click();
      await expect(phone.getByText('대기 중인 요청이 없습니다')).toBeVisible();
      const keys = { phone: await deviceKeyOf(phone), extension: await deviceKeyOf(worker) };

      const db = new Database(databasePath);
      const phoneDevice = { id: await deviceIdOf(keys.phone.publicKey), publicKey: keys.phone.publicKey };
      const extensionDevice = await db.addDevice('extension', keys.extension.publicKey, Date.now());
      db.close();
      await pin(phone, extensionDevice);
      await pin(worker, phoneDevice);
      await worker.evaluate((serverUrl) => chrome.storage.local.set({ serverUrl }), server.url);
      const connected = `extension connected ${extensionDevice.id}`;
      await server.logged(connected);

      const token = await createToken(phone, 'e2e-agent');
      const agent = await connectAgent(server.url, token);
      let opened = 0;
      await use({
        server,
        site,
        databasePath,
        installCode,
        token,
        context,
        phone,
        keys,
        async mcp(tool, args) {
          const result = await agent.callTool({ name: tool, arguments: args });
          const state = result.structuredContent as LoginState;
          if (tool === 'request_login' && state.status === 'pending') opened++;
          return state;
        },
        async restart() {
          const from = server.logs.length;
          await server.restart();
          opened = 0;
          await server.logged(connected, from);
        },
        opened: () => opened,
      });

      await agent.close();
      await phoneBrowser.close();
      await context.close();
      await server.stop();
      await site.close();
      await oidc.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
    { scope: 'worker', timeout: 10_000 },
  ],

  stack: async ({ rig }, use) => {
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
  },
});

export { expect };
