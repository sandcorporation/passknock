import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const english = read('README.md');
const korean = read('README.ko.md');

/** 코드 블록 밖 제목의 수준. 블록 안의 `#` 은 제목이 아니다. */
const headings = (text: string) =>
  [...text.replace(/^ *```[\s\S]*?^ *```$/gm, '').matchAll(/^(#+) /gm)].map((match) => match[1]!.length);
/** 코드 블록. 그림은 글이 언어마다 달라 빼고, 예시의 자리 글은 한 말로 맞춘다. */
const commands = (text: string) =>
  [...text.matchAll(/^ *```(\w+)\n([\s\S]*?)^ *```$/gm)]
    .filter((match) => match[1] !== 'mermaid')
    .map((match) => `${match[1]}\n${match[2]!.replaceAll('<토큰>', '<token>')}`);

describe('두 README', () => {
  it('절의 수와 차례가 같다', () => {
    expect(headings(korean)).toEqual(headings(english));
  });

  it('명령 블록이 같다', () => {
    expect(commands(english).length).toBeGreaterThan(0);
    expect(commands(korean)).toEqual(commands(english));
  });

  it('서로 링크한다', () => {
    expect(english).toContain('](README.ko.md)');
    expect(korean).toContain('](README.md)');
  });
});
