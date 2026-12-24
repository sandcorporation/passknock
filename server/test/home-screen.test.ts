// 홈 화면에 추가하라는 안내를 보일 브라우저
import { describe, expect, it } from 'vitest';
import { inIphoneSafari } from '../web/home-screen.ts';

const WEBKIT = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const IPHONE = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ${WEBKIT}`;
const SAFARI = `${IPHONE} Version/18.0 Mobile/15E148 Safari/604.1`;

describe('홈 화면 안내', () => {
  it('아이폰 Safari 이고 홈 화면 앱이 아닐 때만 보인다', () => {
    expect(inIphoneSafari({ userAgent: SAFARI, standalone: false })).toBe(true);
    expect(inIphoneSafari({ userAgent: SAFARI, standalone: true })).toBe(false);
  });

  it.each([
    ['iOS 의 Chrome', `${IPHONE} CriOS/131.0 Mobile/15E148 Safari/604.1`],
    ['iOS 의 Edge', `${IPHONE} Version/18.0 EdgiOS/131.0 Mobile/15E148 Safari/604.1`],
    ['앱 안의 웹 화면', `${IPHONE} Mobile/15E148`],
    ['아이패드', `Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) ${WEBKIT} Version/18.0 Mobile/15E148 Safari/604.1`],
    ['Android', 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'],
  ])('%s 에는 보이지 않는다', (_, userAgent) => {
    expect(inIphoneSafari({ userAgent, standalone: false })).toBe(false);
  });
});
