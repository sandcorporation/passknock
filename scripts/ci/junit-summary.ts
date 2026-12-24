// junit 에서 느린 시험 열 개를 뽑아 잡 요약에 붙일 표로 낸다.
import { existsSync, readFileSync } from 'node:fs';

const rows = process.argv
  .slice(2)
  .filter((path) => existsSync(path))
  .flatMap((path) => [...readFileSync(path, 'utf8').matchAll(/<testcase\b[^>]*>/g)])
  .map(([tag]) => ({ name: /\sname="([^"]*)"/.exec(tag)?.[1] ?? '', time: Number(/\stime="([^"]*)"/.exec(tag)?.[1] ?? 0) }))
  .sort((a, b) => b.time - a.time)
  .slice(0, 10);
console.log(['| 초 | 시험 |', '|---|---|', ...rows.map((row) => `| ${row.time.toFixed(2)} | ${row.name.replaceAll('|', '\\|')} |`)].join('\n'));
