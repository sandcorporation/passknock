// 푸시 서비스로 나가는 길. 주소는 휴대폰이 준 것이라 공개 호스트가 아니면 부르지 않는다.
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { request } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';

export interface PushRequest {
  endpoint: string;
  headers: Record<string, string>;
  body: Buffer | null;
  signal: AbortSignal;
}

/** 푸시 서비스의 HTTP 상태를 준다. */
export type PushTransport = (request: PushRequest) => Promise<number>;

export type Resolve = (
  hostname: string,
  options: LookupOptions & { all: true },
  done: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/** 안에서만 쓰는 이름 */
const LOCAL_NAME = /(^|\.)(localhost|local|internal|lan|home\.arpa)$/;

/** `https` 이고 IP 도 내부 이름도 아닌 주소. 이름이 가리키는 곳은 보낼 때 다시 본다. */
export function isPublicPushEndpoint(endpoint: string): boolean {
  const url = URL.parse(endpoint);
  if (url?.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.replace(/\.$/, '');
  return !host.startsWith('[') && !isIP(host) && host.includes('.') && !LOCAL_NAME.test(host);
}

const isPublicAddress = (address: string) => ipaddr.process(address).range() === 'unicast';

/** 연결에 쓰는 바로 그 조회에서 거른다. 따로 조회해 보면 그 사이에 답이 바뀔 수 있다. */
function publicLookup(resolve: Resolve): LookupFunction {
  return (hostname, options, done) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      const [first] = addresses ?? [];
      if (error || !first) return done(error ?? new Error('no address'), '');
      if (!addresses.every(({ address }) => isPublicAddress(address))) return done(new Error('private address'), '');
      if (options.all) done(null, addresses);
      else done(null, first.address, first.family);
    });
  };
}

/** 리다이렉트는 따라가지 않는다. */
export function httpsTransport(resolve: Resolve = dnsLookup): PushTransport {
  const lookup = publicLookup(resolve);
  return ({ endpoint, headers, body, signal }) =>
    new Promise((done, fail) => {
      if (!isPublicPushEndpoint(endpoint)) return fail(new Error('endpoint'));
      const sent = request(endpoint, { method: 'POST', headers, lookup, signal, agent: false }, (response) => {
        response.resume();
        response.on('error', fail);
        response.on('end', () => done(response.statusCode ?? 0));
      });
      sent.on('error', fail);
      sent.end(body ?? undefined);
    });
}
