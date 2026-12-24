import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { releaseVersion } from '../pack-extension.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

interface Manifest {
  name: string;
  description: string;
  default_locale: string;
  version: string;
  icons: Record<string, string>;
  permissions: string[];
  host_permissions: string[];
}
const manifest = JSON.parse(read('extension/manifest.json')) as Manifest;

/** 버전 0.1.0 의 zip 이 받은 권한 */
const INSTALLED = ['alarms', 'tabs', 'scripting', 'storage', 'webRequest', '<all_urls>'];

describe('스토어 묶음', () => {
  it('두 언어의 이름과 짧은 설명(132자 안)', () => {
    expect(manifest.default_locale).toBe('en');
    for (const locale of ['en', 'ko']) {
      const messages = JSON.parse(read(`extension/_locales/${locale}/messages.json`)) as Record<string, { message: string }>;
      for (const [field, limit] of [['name', 75], ['description', 132]] as const) {
        const key = /^__MSG_(\w+)__$/.exec(manifest[field])![1]!;
        const text = messages[key]!.message;
        expect(text.length, `${locale} ${field}`).toBeGreaterThan(0);
        expect(text.length, `${locale} ${field}`).toBeLessThanOrEqual(limit);
      }
    }
  });

  it('128px PNG 아이콘', () => {
    const png = readFileSync(new URL(`extension/${manifest.icons['128']}`, root));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([128, 128]);
  });

  it('0.1.0 에서 갱신해도 새 권한이 없다', () => {
    for (const permission of [...manifest.permissions, ...manifest.host_permissions]) {
      expect(INSTALLED).toContain(permission);
    }
  });

  it('권한마다 까닭이 문서에 있다', () => {
    const headings = [...read('docs/store/permissions.md').matchAll(/^### `(.+)`$/gm)].map((match) => match[1]);
    const declared = [...manifest.permissions, ...manifest.host_permissions];
    expect(headings.sort()).toEqual([...declared, ...declared].sort());
  });

  it('설정 화면은 묶음 안의 파일만 부른다', () => {
    const references = [...read('extension/options.html').matchAll(/(?:src|href)="([^"]*)"/g)].map((match) => match[1]!);
    expect(references).not.toHaveLength(0);
    for (const reference of references) expect(reference).not.toMatch(/^([a-z]+:|\/\/)/i);
  });
});

describe('버전', () => {
  const directory = mkdtempSync(join(tmpdir(), 'passknock-version-'));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', directory, ...args], {
      stdio: 'ignore',
    });
  const commit = () => git('commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'x');
  const parts = (version: string) => version.split('.').map(Number);

  it('커밋마다 오르고 같은 커밋은 같다. 얕은 복제는 버전을 내지 않는다', () => {
    git('init', '--quiet');
    commit();
    const first = releaseVersion(directory)!;
    expect(releaseVersion(directory)).toBe(first);
    commit();
    const second = releaseVersion(directory)!;
    expect(second).toMatch(/^\d+\.\d+\.\d+$/);
    for (const [older, newer] of [['0.1.0', first], [first, second]] as const) {
      const [a, b] = [parts(older), parts(newer)];
      const at = a.findIndex((part, index) => part !== b[index]);
      expect(b[at]!, `${older} < ${newer}`).toBeGreaterThan(a[at]!);
    }
    const shallow = join(directory, 'shallow');
    execFileSync('git', ['clone', '--quiet', '--depth', '1', `file://${directory}`, shallow], { stdio: 'ignore' });
    expect(releaseVersion(shallow)).toBeUndefined();
  });
});
