import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getAsset, isSea } from 'node:sea';
import { send } from './http.ts';

const FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: 'dist/app.js', type: 'text/javascript; charset=utf-8' }],
  ['/sw.js', { file: 'dist/sw.js', type: 'text/javascript; charset=utf-8' }],
  ['/app.css', { file: 'public/app.css', type: 'text/css; charset=utf-8' }],
  ['/manifest.webmanifest', { file: 'public/manifest.webmanifest', type: 'application/manifest+json' }],
  ['/icon-192.png', { file: 'public/icon-192.png', type: 'image/png' }],
  ['/icon-512.png', { file: 'public/icon-512.png', type: 'image/png' }],
  ['/apple-touch-icon.png', { file: 'public/apple-touch-icon.png', type: 'image/png' }],
]);

const HEADERS = {
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** 실행 파일에 asset 으로 넣을 파일. 이름은 `server/web/` 기준 경로다. */
export const WEB_FILES: readonly string[] = [...FILES.values()].map(({ file }) => file);

/** 디스크 또는 실행 파일에 넣은 것. 묶으면 `import.meta.url` 이 비므로 디스크에서 읽을 때만 쓴다. */
async function read(file: string): Promise<Buffer> {
  if (isSea()) return Buffer.from(getAsset(file));
  return readFile(new URL(`../web/${file}`, import.meta.url));
}

/** 휴대폰 웹 */
export async function webFiles(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const entry = req.method === 'GET' ? FILES.get(url.pathname) : undefined;
  if (!entry) return send(res, 404);
  const content = await read(entry.file);
  res.writeHead(200, { ...HEADERS, 'content-type': entry.type }).end(content);
}
