import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { chromium, devices, expect, test as base, type BrowserContext, type Page } from '@playwright/test';
import { createAgentToken } from '@passknock/server/auth';
import { Database } from '@passknock/server/db';
import { deviceKeyOf, pin, type BrowserDevice } from './devices.ts';
import { startServer, type ServerProcess } from './server-process.ts';
import { startSite } from './site/server.ts';

const EXTENSION = fileURLToPath(new URL('../extension/dist', import.meta.url));

export interface Stack {
  server: ServerProcess;
  site: { origin: string };
  databasePath: string;
  /** 확장이 올라간 브라우저. 여기에 연 탭이 AI 탭이다. */
  context: BrowserContext;
  phone: Page;
  keys: { phone: BrowserDevice; extension: BrowserDevice };
  /** MCP 도구를 부르고 구조화된 결과를 준다. */
  mcp(tool: string, args: Record<string, string>): Promise<{ id: string; status: string; reason?: string }>;
}

async function connectAgent(serverUrl: string, token: string) {
  const client = new Client({ name: 'e2e', version: '0' });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', serverUrl), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

export const test = base.extend<object, { stack: Stack }>({
  stack: [
    // Playwright 는 첫 인자가 객체 분해 꼴이어야 한다.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const directory = await mkdtemp(join(tmpdir(), 'passknock-e2e-'));
      const databasePath = join(directory, 'passknock.db');
      const site = await startSite();
      const server = await startServer(databasePath);
      const context = await chromium.launchPersistentContext(join(directory, 'profile'), {
        channel: 'chromium',
        args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
      });
      const phoneBrowser = await chromium.launch();
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      const phone = await (await phoneBrowser.newContext(devices['Pixel 7'])).newPage();

      // 화면이 401 을 보였으면 휴대폰의 키가 만들어진 뒤다.
      await phone.goto(server.url);
      await expect(phone.getByRole('status')).toHaveText('등록되지 않은 기기');
      const keys = { phone: await deviceKeyOf(phone), extension: await deviceKeyOf(worker) };

      const db = new Database(databasePath);
      const phoneDevice = await db.addDevice('phone', keys.phone.publicKey, Date.now());
      const extensionDevice = await db.addDevice('extension', keys.extension.publicKey, Date.now());
      const { token } = createAgentToken(db, Date.now());
      db.close();
      await pin(phone, extensionDevice);
      await pin(worker, phoneDevice);
      await worker.evaluate((serverUrl) => chrome.storage.local.set({ serverUrl }), server.url);
      await server.logged(`extension connected ${extensionDevice.id}`);

      const agent = await connectAgent(server.url, token);
      await use({
        server,
        site,
        databasePath,
        context,
        phone,
        keys,
        async mcp(tool, args) {
          const result = await agent.callTool({ name: tool, arguments: args });
          return result.structuredContent as { id: string; status: string; reason?: string };
        },
      });

      await agent.close();
      await phoneBrowser.close();
      await context.close();
      await server.stop();
      await site.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
    { scope: 'worker', timeout: 10_000 },
  ],
});

export { expect };
