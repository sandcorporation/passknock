import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { ExtensionMessage, PROTOCOL_VERSION, type SealedAnswer, type ServerMessage } from '@passknock/protocol';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { authenticateSocket, type DeviceAuth } from './auth.ts';
import type { ExtensionGateway, LoginRequests } from './requests.ts';

export const EXTENSION_PATH = '/extension';

const AUTH_TIMEOUT_MS = 10_000;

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

  connected(): string | undefined {
    return this.#sockets.keys().next().value;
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
    ws?.close(1008);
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
    const timer = setTimeout(() => ws.terminate(), AUTH_TIMEOUT_MS);

    const receive = async (data: RawData) => {
      const message = parse(data);
      if (!message) return ws.terminate();
      if (message.type === 'auth') {
        const device = deviceId ? undefined : await authenticateSocket(this.#auth, { ...message, nonce });
        if (!device) return ws.terminate();
        clearTimeout(timer);
        deviceId = device.id;
        this.#sockets.get(deviceId)?.terminate();
        this.#sockets.set(deviceId, ws);
        this.#send(deviceId, { v: PROTOCOL_VERSION, type: 'ready' });
        this.#log(`extension connected ${deviceId}`);
        return;
      }
      // 폐기했거나 새 연결에 밀린 소켓
      if (!deviceId || this.#sockets.get(deviceId) !== ws) return ws.terminate();
      if (message.type === 'login.request') this.#requests?.attach(deviceId, message.request);
      else this.#requests?.report(deviceId, message.requestId, message.status, message.reason);
    };

    ws.on('message', (data) => {
      receive(data).catch(() => ws.terminate());
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(timer);
      if (deviceId && this.#sockets.get(deviceId) === ws) this.#sockets.delete(deviceId);
    });
    ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'challenge', nonce } satisfies ServerMessage));
  }
}

function parse(data: RawData): ExtensionMessage | undefined {
  try {
    return ExtensionMessage.parse(JSON.parse((data as Buffer).toString('utf8')));
  } catch {
    return undefined;
  }
}
