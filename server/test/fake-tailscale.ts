// Tailscale 의 LocalAPI 흉내. 소켓 하나에서 상태와 기능 켜기 주소를 내고, 다른 `Host` 는 진짜처럼 거절한다.
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FakeStatus {
  BackendState: string;
  AuthURL?: string;
  Self?: { DNSName?: string; CapMap?: Record<string, null>; KeyExpiry?: string };
}

export async function fakeTailscale() {
  const directory = await mkdtemp(join(tmpdir(), 'passknock-ts-'));
  const socketPath = join(directory, 's.sock');
  const state = {
    status: { BackendState: 'NoState' } as FakeStatus,
    /** 없으면 기능 켜기 주소를 내지 못한다. */
    featureUrl: undefined as string | undefined,
    calls: [] as string[],
  };
  const server = createServer((req, res) => {
    state.calls.push(`${req.method} ${req.url}`);
    if (req.headers.host !== 'local-tailscaled.sock') return void res.writeHead(403).end('invalid localapi request');
    if (req.method === 'GET' && req.url === '/localapi/v0/status?peers=false') {
      return void res.end(JSON.stringify(state.status));
    }
    if (req.method === 'POST' && req.url === '/localapi/v0/query-feature?feature=funnel' && state.featureUrl) {
      return void res.end(JSON.stringify({ URL: state.featureUrl }));
    }
    res.writeHead(500).end();
  });
  return {
    socketPath,
    state,
    /** 부르기 전에는 소켓이 없다. */
    async listen() {
      await once(server.listen(socketPath), 'listening');
    },
    async close() {
      if (server.listening) {
        server.closeAllConnections();
        await once(server.close(), 'close');
      }
      await rm(directory, { recursive: true, force: true });
    },
  };
}
