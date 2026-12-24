import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { send } from './http.ts';

const WEB = new URL('../web/', import.meta.url);

const FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: 'dist/app.js', type: 'text/javascript; charset=utf-8' }],
]);

const HEADERS = {
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** 휴대폰 웹 */
export async function webFiles(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const entry = req.method === 'GET' ? FILES.get(url.pathname) : undefined;
  if (!entry) return send(res, 404);
  const content = await readFile(new URL(entry.file, WEB));
  res.writeHead(200, { ...HEADERS, 'content-type': entry.type }).end(content);
}
