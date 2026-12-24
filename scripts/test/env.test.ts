import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const names = (text: string, pattern: RegExp) => new Set([...text.matchAll(pattern)].map((match) => match[1]!));
const NAME = /(PASSKNOCK_[A-Z_]+)/g;

const code = names(
  [
    ...readdirSync(new URL('server/src/', root)).map((file) => `server/src/${file}`),
    'docker-compose.yml',
    'docker-compose.auto-update.yml',
  ]
    .map(read)
    .join('\n'),
  NAME,
);
/** 이미지와 겹친 compose 가 값을 정해 둔 것은 `.env` 로 바꾸지 않는다. */
const fixed = new Set([
  ...names(read('Dockerfile'), /(PASSKNOCK_[A-Z_]+)=/g),
  ...names(read('docker-compose.tailscale.yml'), /(PASSKNOCK_[A-Z_]+):/g),
]);

describe('환경변수 목록', () => {
  it('.env.example 은 코드와 compose 가 읽는 것과 같다', () => {
    const example = names(read('.env.example'), /^(PASSKNOCK_[A-Z_]+)=/gm);
    expect([...example].sort()).toEqual([...code].filter((name) => !fixed.has(name)).sort());
  });

  it.each(['README.md', 'README.ko.md'])('%s 의 표는 코드와 compose 가 읽는 것과 같다', (file) => {
    const table = names(read(file), /^\| `(PASSKNOCK_[A-Z_]+)` \|/gm);
    expect([...table].sort()).toEqual([...code].sort());
  });
});
