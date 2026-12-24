import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium, expect, test } from '@playwright/test';

const run = promisify(execFile);
const PACK = fileURLToPath(new URL('../scripts/pack-extension.ts', import.meta.url));

test('릴리스 zip 을 풀어 올리면 서비스 워커가 뜬다', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'passknock-zip-'));
  const zip = join(directory, 'extension.zip');
  const unpacked = join(directory, 'unpacked');
  await run(process.execPath, [PACK, zip]);
  await run('unzip', ['-q', zip, '-d', unpacked]);

  const context = await chromium.launchPersistentContext(join(directory, 'profile'), {
    channel: 'chromium',
    locale: 'ko-KR',
    args: [`--disable-extensions-except=${unpacked}`, `--load-extension=${unpacked}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    expect(worker.url()).toMatch(/^chrome-extension:\/\/[a-p]{32}\/background\.js$/);
    const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
    expect(manifest.name).toBe('passknock');
    expect(manifest.description).toMatch(/passknock/);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    const { permissions, origins } = await worker.evaluate(() => chrome.permissions.getAll());
    expect(permissions?.sort()).toEqual(['alarms', 'scripting', 'storage', 'webRequest']);
    expect(origins).toEqual(['<all_urls>']);
    // `localhost` 를 받는 개발 설정은 꺼진 채로 나간다.
    expect(await worker.evaluate(() => chrome.storage.local.get('developer'))).toEqual({});
    const settings = await context.newPage();
    await settings.goto(new URL('options.html', worker.url()).href);
    await expect(settings.getByLabel('개발 설정')).not.toBeChecked();
  } finally {
    await context.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
