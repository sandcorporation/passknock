import {
  PROTOCOL_VERSION,
  ServerMessage,
  sign,
  socketAuthBytes,
  type ExtensionMessage,
} from '@passknock/protocol';
import type { DeviceKey } from '@passknock/protocol/keystore';

export type LoginMessage = Extract<ServerMessage, { type: 'login.open' | 'login.answer' | 'login.cancel' }>;

export interface Connection {
  send(message: ExtensionMessage): void;
  close(): void;
}

/** 서버 웹소켓. 서버의 nonce 에 기기 키로 서명해 들어간다. */
export function connect(serverUrl: string, key: DeviceKey, onLogin: (message: LoginMessage) => void): Connection {
  const server = new URL(serverUrl);
  const address = new URL('/extension', server);
  address.protocol = server.protocol === 'http:' ? 'ws:' : 'wss:';
  const socket = new WebSocket(address);

  const send = (message: ExtensionMessage) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  const receive = async (data: string) => {
    const message = ServerMessage.parse(JSON.parse(data));
    if (message.type === 'challenge') {
      const signature = await sign(key.privateKey, socketAuthBytes(server.origin, message.nonce));
      send({ v: PROTOCOL_VERSION, type: 'auth', deviceId: key.deviceId, signature });
    } else if (message.type !== 'ready') onLogin(message);
  };

  socket.addEventListener('message', (event: MessageEvent<string>) => {
    receive(event.data).catch(() => socket.close());
  });

  return { send, close: () => socket.close() };
}
