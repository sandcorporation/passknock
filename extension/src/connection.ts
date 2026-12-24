import {
  MESSAGE_FORMAT,
  PROTOCOL_VERSION,
  ServerMessage,
  sign,
  SOCKET_REJECTED,
  socketAuthBytes,
  type ExtensionMessage,
} from '@passknock/protocol';
import type { DeviceKey } from '@passknock/protocol/keystore';

/** 이 간격의 신호가 오가면 크롬이 서비스 워커를 끄지 않는다. */
export const PING_MS = 20_000;
const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;

export type LoginMessage = Extract<ServerMessage, { type: 'login.open' | 'login.answer' | 'login.cancel' }>;

export interface Socket {
  send(data: string): void;
  close(): void;
}

export interface ConnectionDeps {
  open(address: string, on: { message(data: string): void; close(code: number): void }): Socket;
  after(ms: number, run: () => void): () => void;
  /** 로그인하며 서버에 알리는, 아직 기억하는 요청 */
  holding(): string[];
  /** 서버가 이 확장의 형식을 받는지. 들어갈 때마다 `ready` 앞에 알린다. */
  outdated(serverOutdated: boolean): void;
  /** 로그인이 끝났다. 끊긴 사이의 것을 다시 보낸다. */
  ready(): void;
  login(message: LoginMessage): void;
  /** 서버가 이 기기를 받지 않는다. 이 연결은 더 붙지 않는다. */
  rejected(): void;
}

export interface Connection {
  /** 로그인이 끝난 동안만 보낸다. */
  send(message: ExtensionMessage): void;
  /** 소켓이 없으면 다시 붙을 때를 기다리지 않고 바로 연다. */
  ensure(): void;
  close(): void;
}

export const webSocket: ConnectionDeps['open'] = (address, on) => {
  const socket = new WebSocket(address);
  socket.addEventListener('message', (event: MessageEvent<string>) => on.message(event.data));
  socket.addEventListener('close', (event) => on.close(event.code));
  return {
    send: (data) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    },
    close: () => socket.close(),
  };
};

/** 서버 웹소켓. 서버의 nonce 에 기기 키로 서명해 들어가고, 끊기면 다시 붙는다. */
export function connect(serverUrl: string, key: DeviceKey, deps: ConnectionDeps): Connection {
  const server = new URL(serverUrl);
  const address = new URL('/extension', server);
  address.protocol = server.protocol === 'http:' ? 'ws:' : 'wss:';

  let socket: Socket | undefined;
  let ready = false;
  let awaitingPong = false;
  let retry = FIRST_RETRY_MS;
  let cancelTimer = () => {};
  let closed = false;
  /** 지금 소켓의 서버가 알린 것 */
  let maxFormat: number | undefined;

  const write = (message: ExtensionMessage) => socket?.send(JSON.stringify(message));

  /** 형식을 알리지 않는 서버는 모르는 까닭이 실린 메시지를 받으면 연결을 버린다. */
  const fit = (message: ExtensionMessage): ExtensionMessage =>
    maxFormat === undefined && message.type === 'login.status' && message.reason === 'server_outdated'
      ? { ...message, reason: undefined }
      : message;

  /** 지금 소켓을 버리고 잠시 뒤 다시 연다. 죽은 소켓은 닫힘 알림이 늦어 기다리지 않는다. */
  function drop(): void {
    cancelTimer();
    const old = socket;
    socket = undefined;
    ready = false;
    old?.close();
    if (closed) return;
    cancelTimer = deps.after(retry, open);
    retry = Math.min(retry * 2, MAX_RETRY_MS);
  }

  function ping(): void {
    cancelTimer = deps.after(PING_MS, () => {
      if (awaitingPong) return drop();
      awaitingPong = true;
      write({ v: PROTOCOL_VERSION, type: 'ping' });
      ping();
    });
  }

  async function receive(data: string, from: Socket): Promise<void> {
    const message = ServerMessage.parse(JSON.parse(data));
    if (message.type === 'challenge') {
      maxFormat = message.maxFormat;
      const signature = await sign(key.privateKey, socketAuthBytes(server.origin, message.nonce));
      if (socket !== from) return;
      write({ v: PROTOCOL_VERSION, type: 'auth', deviceId: key.deviceId, signature, holding: deps.holding() });
    } else if (message.type === 'ready') {
      ready = true;
      awaitingPong = false;
      retry = FIRST_RETRY_MS;
      cancelTimer();
      ping();
      deps.outdated((maxFormat ?? 1) < MESSAGE_FORMAT);
      deps.ready();
    } else if (message.type === 'pong') awaitingPong = false;
    else deps.login(message);
  }

  function open(): void {
    cancelTimer();
    const opened: Socket = deps.open(address.href, {
      message: (data) => {
        if (socket !== opened) return;
        receive(data, opened).catch(() => {
          if (socket === opened) drop();
        });
      },
      close: (code) => {
        if (socket !== opened) return;
        if (code === SOCKET_REJECTED) closed = true;
        drop();
        if (code === SOCKET_REJECTED) deps.rejected();
      },
    });
    socket = opened;
    // 로그인까지 가지 못하는 소켓도 버린다.
    cancelTimer = deps.after(PING_MS, drop);
  }

  open();

  return {
    send: (message) => {
      if (ready) write(fit(message));
    },
    ensure: () => {
      if (!socket && !closed) open();
    },
    close: () => {
      closed = true;
      drop();
    },
  };
}
