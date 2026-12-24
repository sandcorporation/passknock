// 화면의 글은 언어 표에만 있다. 표의 키가 같은지는 타입(`Texts`)이 본다.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { en, ko, textsFor } from '../src/texts/index.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HANGUL = /\p{Script=Hangul}/u;
/** 글 표와, 로그인 사이트의 글을 알아보는 데 쓰는 파일 */
const EXCLUDED = ['protocol/src/texts/', 'extension/src/page/fields.ts'];
const HTML = ['server/web/index.html', 'extension/options.html'];

function sources(): string[] {
  return ['protocol/src', 'server/src', 'server/web', 'extension/src', 'extension/manifest.json', ...HTML]
    .flatMap((path) =>
      /\.\w+$/.test(path)
        ? [join(ROOT, path)]
        : readdirSync(join(ROOT, path), { recursive: true, encoding: 'utf8' }).map((name) => join(ROOT, path, name)),
    )
    .map((path) => relative(ROOT, path))
    .filter((path) => /\.(ts|html|json|webmanifest)$/.test(path) && !path.includes('/dist/'))
    .filter((path) => !EXCLUDED.some((excluded) => path.startsWith(excluded)));
}

/** TypeScript 는 주석과 정규식을 뺀 문자열만, 나머지는 주석을 뺀 전체 */
function writings(path: string): string[] {
  const source = readFileSync(join(ROOT, path), 'utf8');
  if (!path.endsWith('.ts')) return source.replace(/<!--.*?-->/gs, '').split('\n');
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true));
  return found;
}

/** 함수는 인자를 넣어 만든 글 */
function flatten(table: object): string[] {
  return Object.values(table).flatMap((value: unknown) => {
    if (typeof value === 'function') return [String((value as (argument: string) => string)('x'))];
    return typeof value === 'object' && value ? flatten(value) : [String(value)];
  });
}

describe('글 표', () => {
  it('화면 코드에는 한글 문자열이 없다', () => {
    const left = sources().flatMap((path) =>
      writings(path)
        .filter((text) => HANGUL.test(text))
        .map((text) => `${path}: ${text.trim()}`),
    );
    expect(left).toEqual([]);
  });

  it('영어 표에는 한글이 없고, 한국어 표의 글은 로케일 말고는 영어 표와 다르다', () => {
    expect(flatten(en).filter((text) => HANGUL.test(text))).toEqual([]);
    const english = new Set(flatten(en));
    expect(flatten(ko).filter((text) => english.has(text))).toEqual([]);
  });

  it('HTML 이 가리키는 글이 표에 있다', () => {
    const keys = HTML.flatMap((path) => [...readFileSync(join(ROOT, path), 'utf8').matchAll(/data-(?:text|title)="(\w+)"/g)]);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.map((match) => match[1]!).filter((key) => !(key in ko.html))).toEqual([]);
  });

  it('ko 로 시작하는 언어만 한국어다', () => {
    expect(['ko', 'ko-KR', 'en-US', 'ja', 'kok-IN', ''].map((language) => textsFor(language).lang)).toEqual([
      'ko',
      'ko',
      'en',
      'en',
      'en',
      'en',
    ]);
  });
});
