// 기기와 토큰의 폐기. DB 에서 지우고 이미 열려 있는 것까지 그 자리에서 끊는다.
import type { Database } from './db.ts';
import type { ExtensionLink } from './extension-link.ts';
import type { LoginRequests } from './requests.ts';

export interface Revocation {
  /** 없는 것이면 거짓 */
  device(id: string): boolean;
  token(id: string): boolean;
}

export function revocation(db: Database, requests: LoginRequests, link: ExtensionLink): Revocation {
  return {
    device(id) {
      if (!db.deleteDevice(id)) return false;
      // 휴대폰이 하나도 남지 않으면 답할 사람이 없다.
      const noPhone = !db.hasPhone();
      requests.cancelWhere((r) => noPhone || r.extensionId === id || r.phoneId === id);
      link.disconnect(id);
      return true;
    },
    token(id) {
      if (db.agentName(id) === undefined) return false;
      // 기록에 이름이 남도록 요청을 먼저 끝낸다.
      requests.cancelWhere((r) => r.agentId === id);
      db.deleteAgentToken(id);
      return true;
    },
  };
}
