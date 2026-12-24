// 아이폰은 Safari 와 홈 화면 앱의 저장소가 달라, Safari 에서 등록하면 홈 화면 앱에서 다시 등록해야 한다.

/** 다른 iOS 브라우저도 Safari 라고 알리므로 이름을 대는 것을 뺀다. */
const OTHER_BROWSERS = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\//;

export interface Browsing {
  userAgent: string;
  /** 홈 화면에서 연 앱 */
  standalone: boolean;
}

export function inIphoneSafari({ userAgent, standalone }: Browsing): boolean {
  return !standalone && /iPhone.*Version\/.*Safari\//.test(userAgent) && !OTHER_BROWSERS.test(userAgent);
}
