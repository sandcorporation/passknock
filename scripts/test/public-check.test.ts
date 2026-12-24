import { describe, expect, it } from 'vitest';
import { findLeaks } from '../ci/public-check.ts';

// 이 파일이 검사에 걸리지 않게 값은 실행 중에 잇는다.
const join = (...parts: string[]) => parts.join('');

describe('공개 저장소 검사', () => {
  it.each([
    ['개인 키', join('-----BEGIN ', 'PRIVATE KEY-----')],
    ['GitHub 토큰', join('gh', 'p_', 'a'.repeat(36))],
    ['passknock 토큰', join('p', 'k_', 'A'.repeat(43))],
    ['주소', join('https:', '//box.mycompany.io/x')],
    ['내부 이름', join('nas.tail1234', '.ts', '.net')],
    ['IP', join('10.20', '.30.40')],
    ['메일 주소', join('someone', '@', 'mail.com')],
  ])('%s', (name, value) => {
    expect(findLeaks('a.ts', `const x = '${value}';`)).toContain(`a.ts:1 ${name}`);
  });
  it('예시·로컬 값은 지나간다', () => {
    const line = 'https://passknock.example.com http://localhost:8080 http://127.0.0.1 192.0.2.10 a@example.com';
    expect(findLeaks('a.ts', `${line}\nchrome.storage.local.set()\nhttp://\${host}/`)).toEqual([]);
  });
});
