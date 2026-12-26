// 공개 저장소 검사: 비밀값이나 실제 호스트 꼴이 추적 파일에 있으면 실패한다. 걸린 값은 찍지 않는다.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const SECRETS: [string, RegExp][] = [
  ['개인 키', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub 토큰', /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['클라우드 키', /\b(AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/],
  ['API 키', /\bsk-[A-Za-z0-9_-]{32,}/],
  ['채팅 토큰·웹훅', /\bxox[abprs]-[A-Za-z0-9-]{10,}|discord(app)?\.com\/api\/webhooks\/\d+|hooks\.slack\.com\/services\//],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['passknock 토큰', /\bpk_[A-Za-z0-9_-]{43}\b/],
];

const PUBLIC_HOSTS = [
  'localhost',
  'example.com',
  'example.net',
  'example.org',
  'github.com',
  'ghcr.io',
  'apache.org',
  'www.apache.org',
  'nodejs.org',
  'developer.chrome.com',
  'chromewebstore.google.com',
  'tailscale.com',
  'login.tailscale.com',
  // compose 의 서비스 이름
  'passknock',
];
const RESERVED_SUFFIX = /\.(example|test|invalid|localhost|example\.com|example\.net|example\.org)$/;
/** 문서용 대역과 자기 자신 */
const RESERVED_IP = /^(127\.|0\.0\.0\.0$|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/;

const URL_HOST = /\b(?:https?|wss?|ssh):\/\/(?:[^\s/'"`@]*@)?([A-Za-z0-9.-]+)/g;
const PRIVATE_NAME = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ts\.net|home\.arpa|co\.kr)\b/gi;
const IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g;
const EMAIL = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g;

const allowedHost = (host: string) => PUBLIC_HOSTS.includes(host) || RESERVED_SUFFIX.test(host) || RESERVED_IP.test(host);

/** 잠금 파일과 라이선스는 남의 글이라 비밀값만 본다. */
const THIRD_PARTY = /^(pnpm-lock\.yaml|LICENSE)$/;

export function findLeaks(file: string, content: string): string[] {
  return content.split('\n').flatMap((line, index) => {
    const found = SECRETS.filter(([, pattern]) => pattern.test(line)).map(([name]) => name);
    if (!THIRD_PARTY.test(file)) {
      if ([...line.matchAll(URL_HOST)].some((m) => !allowedHost(m[1]!.toLowerCase()))) found.push('주소');
      if ([...line.matchAll(PRIVATE_NAME)].some((m) => !allowedHost(m[0].toLowerCase()))) found.push('내부 이름');
      if ([...line.matchAll(IPV4)].some((m) => !RESERVED_IP.test(m[0]))) found.push('IP');
      if ([...line.matchAll(EMAIL)].some((m) => !allowedHost(m[1]!) && m[0] !== 'noreply@anthropic.com')) {
        found.push('메일 주소');
      }
    }
    return found.map((name) => `${file}:${index + 1} ${name}`);
  });
}

if (import.meta.main) {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const leaks = files.flatMap((file) => findLeaks(file, readFileSync(file, 'utf8')));
  for (const leak of leaks) console.error(leak);
  console.log(`public-check: ${files.length} files, ${leaks.length} leaks`);
  process.exitCode = leaks.length ? 1 : 0;
}
