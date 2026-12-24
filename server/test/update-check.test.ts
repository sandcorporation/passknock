// 갱신 물음: 열린 요청이 없으면 `ready` 이고 잠시 새 요청을 받지 않는다. 물음은 유닉스 소켓으로만 온다.
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PAUSE_MS } from '../src/requests.ts';
import { askRunningServer, listenUpdateCheck, updateCheckPath } from '../src/update-check.ts';
import { startApp } from './harness.ts';

const URL_ = 'https://login.example.com/';

let server: Awaited<ReturnType<typeof startApp>>;
let directory: string;
let path: string;
let closeCheck: () => Promise<void>;

beforeEach(async () => {
  server = await startApp();
  directory = await mkdtemp(join(tmpdir(), 'passknock-'));
  path = updateCheckPath(join(directory, 'passknock.db'));
  closeCheck = listenUpdateCheck(path, () => server.app.requests.pause(), () => {});
});

afterEach(async () => {
  await closeCheck();
  await server.close();
  await rm(directory, { recursive: true, force: true });
});

async function requestText(agent: Awaited<ReturnType<typeof server.agent>>) {
  const result = await agent.client.callTool({ name: 'request_login', arguments: { url: URL_ } });
  return { isError: result.isError === true, text: (result.content as { text: string }[])[0]!.text };
}

describe('갱신 물음', () => {
  it('열린 요청이 없으면 ready 이고, 그 뒤 request_login 은 잠시 뒤 다시 하라는 답이며 확장에 아무것도 안 간다', async () => {
    const link = await server.connect();
    const agent = await server.agent();
    await expect(askRunningServer(path)).resolves.toBe('ready');
    const answer = await requestText(agent);
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/server is updating.*again/);
    await link.heard();
    expect(link.inbox).toEqual([]);
  });

  it('바뀌지 않으면 PAUSE_MS 뒤에 다시 받는다', async () => {
    const link = await server.connect();
    const agent = await server.agent();
    await askRunningServer(path);
    // 조용한 소켓은 서버가 끊으므로 신호를 보내며 당긴다.
    await server.live(link, PAUSE_MS - 1);
    expect((await requestText(agent)).isError).toBe(true);
    await server.live(link, 1);
    await expect(agent.login('request_login', { url: URL_ })).resolves.toMatchObject({ status: 'pending' });
  });

  it('열린 요청이 있으면 busy 이고 아무것도 막지 않으며, 끝나면 ready 다', async () => {
    await server.connect();
    const agent = await server.agent();
    const { id } = await agent.login('request_login', { url: URL_ });
    await expect(askRunningServer(path)).resolves.toBe('busy');
    expect(server.app.requests.paused).toBe(false);
    await agent.login('cancel_login', { id });
    await expect(askRunningServer(path)).resolves.toBe('ready');
    // 앞서 끝난 요청의 상태는 막힌 동안에도 읽는다.
    await expect(agent.login('wait_login', { id })).resolves.toMatchObject({ status: 'failed' });
  });

  it('듣는 서버가 없으면 답이 없다', async () => {
    await expect(askRunningServer(join(directory, 'none.sock'))).resolves.toBe('none');
  });

  it('접속만 받고 말이 없는 서버는 답이 없다', async () => {
    const silent = createServer();
    const silentPath = join(directory, 'silent.sock');
    await once(silent.listen(silentPath), 'listening');
    await expect(askRunningServer(silentPath, 10)).resolves.toBe('none');
    silent.close();
  });
});
