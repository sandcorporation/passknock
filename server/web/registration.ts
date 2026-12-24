// 등록이 풀린 것을 알아챈다. 휴대폰 API 를 부르는 길에 한 번 씌운다.
import { UnknownDevice, type DeviceCall } from '@passknock/protocol';

/** 모르는 기기라는 답이면 `unregistered` 를 마친 뒤에 넘긴다. 다른 401(시계 어긋남, 서명)은 그대로 넘긴다. */
export function watchRegistration(call: DeviceCall, unregistered: () => Promise<void>): DeviceCall {
  return async (...args) => {
    const response = await call(...args);
    if (response.status !== 401) return response;
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => undefined);
    if (UnknownDevice.safeParse(body).success) await unregistered();
    return response;
  };
}
