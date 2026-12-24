// 서버의 바깥 경계를 두드리는 도우미: 가짜 시계, 가짜 확장 소켓, 서명한 휴대폰 호출, MCP 클라이언트.
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  API_HEADERS,
  apiSigningBytes,
  deviceIdOf,
  generateEphemeralKey,
  generateSigningKey,
  sign,
  signRequest,
  socketAuthBytes,
  type ExtensionMessage,
  type KeyPair,
  type RequestBundle,
  type ServerMessage,
} from '@passknock/protocol';
import { WebSocket } from 'ws';
import { createApp, type AppOptions } from '../src/app.ts';
import { createAgentToken } from '../src/auth.ts';
import type { Clock } from '../src/clock.ts';
import { Database } from '../src/db.ts';
import type { LoginState } from '../src/requests.ts';

export const PUBLIC_URL = 'https://passknock.example.com';

/** 휴대폰이 본 화면에 대한 호출 경로 */
export const screenPath = ({ requestId, ephemeralKey }: RequestBundle, verb = 'answer') =>
  `/api/requests/${requestId}/${verb}?screen=${ephemeralKey}`;

export function fakeClock() {
  let now = 1_800_000_000_000;
  const timers = new Set<{ at: number; ms: number; run: () => void }>();
  const watchers = new Set<() => void>();
  const clock: Clock = {
    now: () => now,
    after(ms, run) {
      const timer = { at: now + ms, ms, run };
      timers.add(timer);
      for (const watch of [...watchers]) watch();
      return () => timers.delete(timer);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const timer of [...timers]) {
      if (timer.at <= now && timers.delete(timer)) timer.run();
    }
  };
  /** 서버가 `ms` 짜리 기다림을 걸 때까지 */
  const scheduled = (ms: number) =>
    new Promise<void>((resolve) => {
      const watch = () => {
        if (![...timers].some((t) => t.ms === ms)) return;
        watchers.delete(watch);
        resolve();
      };
      watchers.add(watch);
      watch();
    });
  return { clock, advance, scheduled };
}

export interface TestDevice extends KeyPair {
  deviceId: string;
}

export async function device(): Promise<TestDevice> {
  const pair = await generateSigningKey();
  return { ...pair, deviceId: await deviceIdOf(pair.publicKey) };
}

export async function startApp(options: Pick<AppOptions, 'pushTransport' | 'log'> = {}) {
  const time = fakeClock();
  const db = new Database(':memory:');
  const phone = await device();
  const extension = await device();
  await db.addDevice('phone', phone.publicKey, time.clock.now());
  await db.addDevice('extension', extension.publicKey, time.clock.now());
  const app = createApp({ db, publicUrl: PUBLIC_URL, clock: time.clock, ...options });
  await once(app.server.listen(0), 'listening');
  const base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const agents: Client[] = [];

  async function call(signer: TestDevice, method: string, path: string, body = '', nonce: string = crypto.randomUUID()) {
    const at = time.clock.now();
    const bytes = await apiSigningBytes({ audience: PUBLIC_URL, method, path, time: at, nonce, body });
    const headers = {
      [API_HEADERS.device]: signer.deviceId,
      [API_HEADERS.time]: String(at),
      [API_HEADERS.nonce]: nonce,
      [API_HEADERS.signature]: await sign(signer.privateKey, bytes),
    };
    const send = () => fetch(`http://${base}${path}`, { method, headers, ...(body && { body }) });
    return Object.assign(await send(), { replay: send });
  }

  /** 서버 메시지를 차례로 받는 가짜 확장 */
  async function openSocket(signer: TestDevice = extension, holding: string[] = []) {
    const socket = new WebSocket(`ws://${base}/extension`);
    const inbox: ServerMessage[] = [];
    let arrived = () => {};
    socket.on('message', (data) => {
      inbox.push(JSON.parse((data as Buffer).toString()) as ServerMessage);
      arrived();
    });
    const next = async () => {
      while (inbox.length === 0) await new Promise<void>((resolve) => (arrived = resolve));
      return inbox.shift()!;
    };
    const send = (message: ExtensionMessage) => socket.send(JSON.stringify(message));
    const closed = once(socket, 'close');
    const challenge = await next();
    if (challenge.type !== 'challenge') throw new Error('challenge');
    const signature = await sign(signer.privateKey, socketAuthBytes(PUBLIC_URL, challenge.nonce));
    send({ v: 1, type: 'auth', deviceId: signer.deviceId, signature, holding });
    /** 앞서 보낸 것을 서버가 다 읽을 때까지 */
    const heard = async () => {
      send({ v: 1, type: 'ping' });
      const reply = await next();
      if (reply.type !== 'pong') throw new Error(`pong 대신 ${reply.type}`);
    };
    return { socket, challenge, next, send, closed, inbox, heard };
  }

  type Link = Awaited<ReturnType<typeof openSocket>>;

  /** 로그인까지 마친 가짜 확장 */
  async function connect(holding: string[] = []): Promise<Link> {
    const link = await openSocket(extension, holding);
    const ready = await link.next();
    if (ready.type !== 'ready') throw new Error('ready');
    return link;
  }

  /** 서버가 소켓이 닫힌 것을 알 때까지 */
  async function disconnect(link: Link): Promise<void> {
    link.socket.close();
    await time.scheduled(60_000);
  }

  /** 신호를 보내며 시간을 당긴다. 조용하면 서버가 소켓을 끊는다. */
  async function live(link: Link, ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 20_000) {
      time.advance(Math.min(left, 20_000));
      // 당긴 끝에 만료가 걸리면 pong 앞에 다른 알림이 온다. 모아 두었다가 돌려놓는다.
      link.send({ v: 1, type: 'ping' });
      const others: ServerMessage[] = [];
      for (let reply = await link.next(); reply.type !== 'pong'; reply = await link.next()) others.push(reply);
      link.inbox.push(...others);
    }
  }

  /** 확장이 서명한 요청을 올린다. */
  async function raise(link: Link, requestId: string, expiresAt: number, origin = 'https://login.example.com') {
    const ephemeral = await generateEphemeralKey();
    const request = await signRequest(
      {
        requestId,
        origin,
        documentId: 'DOC',
        fieldKinds: ['password'],
        formOrigin: origin,
        expiresAt,
        ephemeralKey: ephemeral.publicKey,
      },
      extension,
    );
    link.send({ v: 1, type: 'login.request', request });
    return request;
  }

  /** 확장이 서명한 요청까지 올라온 상태를 만든다. */
  async function signedLogin(agentId = 'agent', link?: Link) {
    link ??= await connect();
    const login = app.requests.create(agentId, 'https://login.example.com/');
    const open = await link.next();
    if (open.type !== 'login.open') throw new Error('open');
    const request = await raise(link, login.id, open.expiresAt);
    await link.heard();
    return { link, login, request };
  }

  /** MCP 도구를 부른다. */
  async function agent() {
    const { token, id } = createAgentToken(db, 'test-agent', time.clock.now());
    const client = new Client({ name: 'test', version: '0' });
    agents.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const tool = async (name: string, args: Record<string, string>) => {
      const result = await client.callTool({ name, arguments: args });
      return result.isError ? 'error' : (result.structuredContent as LoginState);
    };
    const login = async (name: string, args: Record<string, string>) => {
      const state = await tool(name, args);
      if (state === 'error') throw new Error(name);
      return state;
    };
    return { id, client, tool, login };
  }

  async function close(): Promise<void> {
    await Promise.all(agents.map((client) => client.close()));
    await app.close();
    db.close();
  }

  return { time, db, app, base, phone, extension, call, openSocket, connect, disconnect, live, raise, signedLogin, agent, close };
}
