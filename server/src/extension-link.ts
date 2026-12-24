import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  ExtensionMessage,
  MESSAGE_FORMAT,
  PROTOCOL_VERSION,
  SOCKET_BAD_SIGNATURE,
  SOCKET_REJECTED,
  type SealedAnswer,
  type ServerMessage,
} from '@passknock/protocol';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { authenticateSocket, type DeviceAuth } from './auth.ts';
import type { ExtensionGateway, LoginRequests } from './requests.ts';

export const EXTENSION_PATH = '/extension';

const AUTH_TIMEOUT_MS = 10_000;
/** 확장은 20초마다 신호를 보낸다. 두 번 넘게 조용하면 꺼진 PC 로 본다. */
export const SILENCE_MS = 45_000;

/** 확장의 웹소켓. 기기 키 서명을 마친 소켓만 요청을 주고받는다. */
export class ExtensionLink implements ExtensionGateway {
  readonly #server = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  readonly #sockets = new Map<string, WebSocket>();
  readonly #auth: DeviceAuth;
  readonly #log: (line: string) => void;
  #requests?: LoginRequests;

  constructor(auth: DeviceAuth, log: (line: string) => void) {
    this.#auth = auth;
    this.#log = log;
  }

  bind(requests: LoginRequests): void {
    this.#requests = requests;
  }

  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.#server.handleUpgrade(request, socket, head, (ws) => this.#accept(ws));
  }

  connected(pc?: string): string | undefined {
    if (pc === undefined) return this.#sockets.keys().next().value;
    return this.#sockets.has(pc) ? pc : undefined;
  }

  open(extensionId: string, login: { requestId: string; url: string; expiresAt: number }): boolean {
    return this.#send(extensionId, { v: PROTOCOL_VERSION, type: 'login.open', ...login });
  }

  answer(extensionId: string, requestId: string, answer: SealedAnswer): boolean {
    return this.#send(extensionId, { v: PROTOCOL_VERSION, type: 'login.answer', requestId, answer });
  }

  cancel(extensionId: string, requestId: string): void {
    this.#send(extensionId, { v: PROTOCOL_VERSION, type: 'login.cancel', requestId });
  }

  /** 폐기한 확장. 지금부터 그 소켓의 말은 듣지 않는다. */
  disconnect(deviceId: string): void {
    const ws = this.#sockets.get(deviceId);
    this.#sockets.delete(deviceId);
    // 앞서 보낸 login.cancel 이 닿도록 닫는 절차를 밟는다.
    ws?.close(SOCKET_REJECTED);
  }

  close(): void {
    for (const ws of this.#server.clients) ws.terminate();
    this.#sockets.clear();
  }

  #send(extensionId: string, message: ServerMessage): boolean {
    const ws = this.#sockets.get(extensionId);
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  }

  #accept(ws: WebSocket): void {
    const nonce = randomBytes(32).toString('base64url');
    let deviceId: string | undefined;
    const { clock } = this.#auth;
    // 로그인 전에는 로그인 기한, 뒤에는 침묵 기한.
    let cancelDeadline = clock.after(AUTH_TIMEOUT_MS, () => ws.terminate());
    const heard = () => {
      cancelDeadline();
      cancelDeadline = clock.after(SILENCE_MS, () => ws.terminate());
    };

    const receive = async (data: RawData) => {
      const message = parse(data);
      if (!message) return ws.terminate();
      if (message.type === 'auth') {
        if (deviceId) return ws.terminate();
        const device = await authenticateSocket(this.#auth, { ...message, nonce });
        if (device === 'unknown_device') return ws.close(SOCKET_REJECTED);
        if (device === 'bad_signature') {
          // 공개 주소가 바뀌면 여기로 온다.
          this.#log(`extension signature rejected ${message.deviceId}`);
          return ws.close(SOCKET_BAD_SIGNATURE);
        }
        if (ws.readyState !== WebSocket.OPEN) return ws.terminate();
        heard();
        deviceId = device.id;
        this.#sockets.get(deviceId)?.terminate();
        this.#sockets.delete(deviceId);
        this.#sockets.set(deviceId, ws);
        this.#send(deviceId, { v: PROTOCOL_VERSION, type: 'ready' });
        this.#requests?.reconnected(deviceId, message.holding);
        this.#log(`extension connected ${deviceId}`);
        return;
      }
      // 닫는 중인 소켓의 말은 듣지 않는다. 끊어 버리면 닫힘 코드가 닿지 않는다.
      if (ws.readyState !== WebSocket.OPEN) return;
      // 새 연결에 밀린 소켓
      if (!deviceId || this.#sockets.get(deviceId) !== ws) return ws.terminate();
      heard();
      if (message.type === 'ping') this.#send(deviceId, { v: PROTOCOL_VERSION, type: 'pong' });
      else if (message.type === 'login.request') this.#requests?.attach(deviceId, message.request);
      else this.#requests?.report(deviceId, message.requestId, message.status, message.reason);
    };

    ws.on('message', (data) => {
      receive(data).catch(() => ws.terminate());
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      cancelDeadline();
      // 새 소켓으로 바뀐 옛 소켓이 닫히는 것은 끊김이 아니다.
      if (!deviceId || this.#sockets.get(deviceId) !== ws) return;
      this.#sockets.delete(deviceId);
      this.#requests?.disconnected(deviceId);
    });
    const challenge: ServerMessage = { v: PROTOCOL_VERSION, type: 'challenge', nonce, maxFormat: MESSAGE_FORMAT };
    ws.send(JSON.stringify(challenge));
  }
}

function parse(data: RawData): ExtensionMessage | undefined {
  try {
    return ExtensionMessage.parse(JSON.parse((data as Buffer).toString('utf8')));
  } catch {
    return undefined;
  }
}
