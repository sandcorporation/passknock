// 한국어 글. 키는 영어 표(`en.ts`)가 모두 갖는다.
import type { DeviceKind, FieldKind, JoinFailure, LoginStatus } from '../index.ts';

/**
 * 서버가 보내는 푸시 본문. 옛 서비스 워커는 받은 글을 그대로 보이므로 바꾸지 않는다.
 * 새 서비스 워커는 이 글을 알아보고 언어에 맞게 보인다.
 */
export const PUSH_BODY = { login: '로그인 요청', newPhone: '새 휴대폰이 등록되었습니다' } as const;

const UNREACHABLE = '서버에 연결할 수 없습니다';
const CANNOT_CONNECT = '연결하지 못했습니다';

const JOIN_FAILURES: Record<Exclude<JoinFailure, 'denied'>, string> = {
  busy: '다른 기기를 연결하는 중입니다',
  unreachable: UNREACHABLE,
  mismatch: '전달받은 키가 맞지 않아 멈췄습니다',
  different: '번호가 달라 취소했습니다',
  expired: '시간이 지났습니다',
  cancelled: '취소했습니다',
};

export const ko = {
  lang: 'ko',
  /** 날짜와 시각의 표시 */
  locale: 'ko-KR',

  push: { login: PUSH_BODY.login as string, newPhone: PUSH_BODY.newPhone as string, test: '시험 알림' },

  /** HTML 의 `data-text`·`data-title` 이 가리키는 글 */
  html: {
    pending: '대기',
    devices: '기기',
    tokens: '토큰',
    history: '기록',
    settings: '설정',
    offline: UNREACHABLE,
    optionsTitle: 'passknock 설정',
    serverAddress: '서버 주소',
    developer: '개발 설정',
    developerHint: 'localhost 서버를 받는다',
    pair: '페어링',
    same: '같음',
    different: '다름',
    cancel: '취소',
  },

  unreachable: UNREACHABLE,
  cannotConnect: CANNOT_CONNECT,
  sent: '보냈습니다',
  notSent: '보내지 못했습니다',
  denied: '거절했습니다',
  closed: '닫았습니다',
  deny: '거절',
  close: '닫기',

  // 요청
  fields: { username: '아이디', password: '비밀번호', code: '인증번호' } satisfies Record<FieldKind, string>,
  status: {
    pending: '대기',
    needs_code: '이어서 입력',
    submitted: '제출',
    rejected: '사이트가 거절',
    denied: '거절',
    expired: '만료',
    unsupported: '지원 안 함',
    pc_offline: 'PC 꺼짐',
    failed: '실패',
  } satisfies Record<LoginStatus, string>,
  sendsTo: (host: string) => `보내는 곳: ${host}`,
  retriesLeft: (count: number) => `남은 횟수 ${count}`,
  confirmAddress: '주소 확인',
  addressMoved: '주소가 바뀜',
  newSite: '처음 보는 사이트',
  useSaved: '저장된 계정으로 로그인',
  typeInstead: '직접 입력',
  saveOnPhone: '이 휴대폰에 저장',
  logIn: '로그인',
  badSignature: '요청의 서명을 확인할 수 없습니다',
  notSavedOnPhone: '이 휴대폰에는 저장되지 않음',
  unknownDevice: '등록되지 않은 기기',
  noRequests: '대기 중인 요청이 없습니다',

  // 등록
  loginFailures: { denied: '허용되지 않은 사용자', failed: '로그인하지 못했습니다' },
  wrongCode: '설치 코드가 틀립니다',
  codeBlocked: '설치 코드가 막혔습니다',
  notRegistered: '등록하지 못했습니다',
  addToHomeScreen: '홈 화면에 추가한 뒤 그 앱에서 등록하세요',
  connectOtherPhone: '다른 휴대폰에 연결',
  installCode: '설치 코드',
  register: '등록',

  // 기기·토큰·기록
  revoke: '폐기',
  phone: '휴대폰',
  extension: '확장',
  thisDevice: (name: string) => `${name} (이 기기)`,
  lastPhoneWarning: '마지막 휴대폰입니다. 폐기하면 되돌릴 수 없고, 서버에서 새 설치 코드를 내야 합니다.',
  revokeWarning: '이 휴대폰을 폐기하면 되돌릴 수 없습니다.',
  revokeFailed: '폐기하지 못했습니다',
  noDevices: '기기 없음',
  agentName: '에이전트 이름',
  create: '만들기',
  token: '토큰',
  noTokens: '토큰 없음',
  createFailed: '만들지 못했습니다',
  noHistory: '기록 없음',
  loadFailed: '불러오지 못했습니다',

  // 설정
  notificationsOn: '알림 켜짐',
  notificationsOff: '알림 꺼짐',
  turnOffNotifications: '알림 끄기',
  turnOnNotifications: '알림 켜기',
  notificationsFailed: '알림을 바꾸지 못했습니다',
  homeScreenForNotifications: '홈 화면에 추가하면 알림을 켤 수 있습니다',
  noNotificationSupport: '알림을 지원하지 않는 브라우저',
  notificationsBlocked: '브라우저에서 알림 차단됨',
  savedSites: '저장된 사이트',
  eraseAll: '모두 지우기',
  erase: '지우기',
  eraseFailed: '지우지 못했습니다',
  noSavedSites: '저장된 사이트 없음',

  // 페어링
  kinds: { phone: '휴대폰', extension: '크롬 확장' } satisfies Record<DeviceKind, string>,
  joinFailures: { ...JOIN_FAILURES, denied: '승인하지 않았습니다' } satisfies Record<JoinFailure, string>,
  waitingForRegisteredPhone: '등록된 휴대폰을 기다리는 중',
  waitingForApproval: '승인 대기',
  approve: '승인',
  connected: '연결했습니다',
  waitingForNewDevice: '새 기기를 기다리는 중',
  keyMismatch: JOIN_FAILURES.mismatch,
  connectNewDevice: '새 기기 연결',
  checkNumber: '번호 확인',

  // 확장 설정
  extensionJoinFailures: { ...JOIN_FAILURES, denied: '휴대폰에서 거절했습니다' } satisfies Record<JoinFailure, string>,
  notPaired: '페어링 안 됨',
  paired: (server: string) => `페어링됨: ${server}`,
  connectionRejected: (server: string) => `연결 거절됨: ${server}`,
  pairAgain: '다시 페어링',
  updateServer: '서버를 갱신하세요',
  untrustedPhone: '확인되지 않은 휴대폰의 답을 거절했습니다',
  waitingForPhoneApproval: '휴대폰 승인 대기',
  waitingForPhone: '휴대폰을 기다리는 중',
  httpsOnly: 'https 주소만 됩니다',
  serverPermissionNeeded: '서버 접근 권한이 필요합니다',
  pairingFailed: '페어링하지 못했습니다',
};

export type Texts = typeof ko;
