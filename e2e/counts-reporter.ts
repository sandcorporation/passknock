// 시험이 붙인 건수를 한 표로 모아 시험 출력과 PR 검사 요약에 낸다. 건수만 있고 표식 값은 없다.
import { appendFileSync } from 'node:fs';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { PLACES, type Row } from './leaks.ts';

export const COUNTS = 'leak-counts';

const HEADINGS = ['input', 'keydown', 'fetch', 'XHR', '폴링', '저장소·채널', 'MCP', '서버 로그', 'DB', 'WAL', '휴대폰 DB', 'localStorage', '캐시'];

export default class CountsReporter implements Reporter {
  /** 시험 파일의 순서로 낸다. 대조군이 먼저다. */
  readonly #rows: { line: number; text: string }[] = [];

  onTestEnd(test: TestCase, result: TestResult): void {
    for (const attachment of result.attachments) {
      if (attachment.name !== COUNTS) continue;
      const row = JSON.parse(attachment.body!.toString()) as Row;
      const text = `| ${test.title} | ${PLACES.map((place) => row[place] ?? '-').join(' | ')} |`;
      this.#rows.push({ line: test.location.line, text });
    }
  }

  onEnd(): void {
    if (this.#rows.length === 0) return;
    const table = [
      '표식 값 건수 (AI 탭 감지기 여섯, 서버 밖 네 곳, 휴대폰 저장소 세 곳)',
      '',
      `| 시험 | ${HEADINGS.join(' | ')} |`,
      `|---|${HEADINGS.map(() => '---:').join('|')}|`,
      ...this.#rows.sort((a, b) => a.line - b.line || a.text.localeCompare(b.text)).map((row) => row.text),
      '',
    ].join('\n');
    process.stdout.write(`\n${table}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${table}`);
  }
}
