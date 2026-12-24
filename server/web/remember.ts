// 요청 하나 동안의 저장·승인 판단. 바탕 키와 푼 값은 여기(메모리)에만 있고 요청이 끝나면 버린다.
import type { Bytes, FieldKind, FieldValues, LoginStatus, RequestBundle } from '@passknock/protocol';
import { openAccount, sealAccount, unlock, type Account, type SavedRow, type Site, type Vault } from './vault.ts';

/** 화면 하나에 보일 것 */
export interface Offer {
  /** 이 화면에 쓸 저장값이 있다. 누르기 전에는 보내지 않는다. */
  saved: boolean;
  /** 승인한 화면과 같은 곳이라 묻지 않고 잇는 값 */
  resume?: FieldValues;
  /** 「이 휴대폰에 저장」을 보이면 그 처음 상태 */
  keep?: boolean;
  /** 암호 관리자가 알아보지 못하게 칸을 만든다 */
  hide: boolean;
}

const NOTHING: Offer = { saved: false, hide: false };

interface Given {
  value: string;
  site: Site;
}

const siteOf = ({ origin, formOrigin }: Site): Site => ({ origin, formOrigin });
const same = (a: Site | undefined, b: Site): boolean => a?.origin === b.origin && a.formOrigin === b.formOrigin;

const pick = (account: Partial<Account>, kinds: FieldKind[]): FieldValues =>
  Object.fromEntries(kinds.map((kind) => [kind, account[kind as keyof Account]]));

export function createRemember(vault: Vault) {
  const { store, passkeys } = vault;
  /** 지문을 댄 뒤의 바탕 키. AES 키는 쓰는 순간의 출처로 만든다. */
  let key: CryptoKey | undefined;
  /** 「저장된 계정으로 로그인」을 누른 화면 */
  let approved: Site | undefined;
  /** 이 요청에서 푼 저장값. 거절된 뒤에는 아이디만 남는다. */
  let unlocked: (Site & { username: string; password?: string }) | undefined;
  /** 낸 값. 비밀번호는 저장을 켜고 직접 친 것만 남긴다. */
  let username: Given | undefined;
  let password: Given | undefined;
  let sentPassword = false;
  let checked = true;
  let over = false;
  let screen: { site: Site; kinds: FieldKind[]; passkey?: { id: Bytes }; row?: SavedRow } | undefined;

  const usernameAt = (site: Site): string | undefined =>
    username && same(username.site, site) ? username.value : same(unlocked, site) ? unlocked?.username : undefined;

  /** 지문은 요청에 한 번만 묻는다. 늦게 온 결과는 들지 않는다. */
  async function hold(): Promise<CryptoKey | undefined> {
    if (key) return key;
    const held = await unlock(vault, screen?.passkey);
    if (over) return undefined;
    key = held;
    return key;
  }

  async function offer(bundle: RequestBundle): Promise<Offer> {
    screen = undefined;
    const site = siteOf(bundle);
    const kinds = bundle.fieldKinds;
    const refused = bundle.retriesLeft !== undefined;
    if (refused) {
      approved = undefined;
      password = undefined;
      delete unlocked?.password;
    }
    if (over || !(await passkeys.available())) return NOTHING;
    const passkey = await store.passkey();
    if (passkey && 'unsupported' in passkey) return NOTHING;
    const usable = passkey !== undefined && !refused && !kinds.includes('code');
    const row = usable ? await store.row(bundle.origin) : undefined;
    screen = { site, kinds, ...(passkey && { passkey }), ...(row?.formOrigin === bundle.formOrigin && { row }) };

    const asksPassword = kinds.includes('password');
    const resumable =
      screen.row && unlocked && same(approved, site) && same(unlocked, site) && !(asksPassword && sentPassword);
    const savable = asksPassword && (kinds.includes('username') || usernameAt(site) !== undefined);
    return {
      saved: screen.row !== undefined,
      ...(resumable && { resume: pick(unlocked!, kinds) }),
      ...(savable && { keep: checked }),
      hide: asksPassword,
    };
  }

  /** 「저장된 계정으로 로그인」. 지문을 묻고 푼다. 취소하거나 못 풀면 undefined. */
  async function approve(): Promise<FieldValues | undefined> {
    const at = screen;
    if (!at?.row) return undefined;
    const held = await hold();
    if (!held) return undefined;
    const account = await openAccount(held, at.site, at.row).catch(() => undefined);
    // 그 사이 끝났거나 화면이 바뀌었으면 승인으로 치지 않는다.
    if (!account || over || screen !== at) return undefined;
    approved = at.site;
    unlocked = { ...at.site, ...account };
    return pick(account, at.kinds);
  }

  /** 이 화면의 값을 낸다. `keep` 은 직접 친 화면의 저장 칸 상태다. */
  function sent(bundle: RequestBundle, values: FieldValues, keep?: boolean): void {
    const site = siteOf(bundle);
    if (keep !== undefined) checked = keep;
    if (values.username !== undefined) username = { value: values.username, site };
    if (values.password === undefined) return;
    sentPassword = true;
    password = keep ? { value: values.password, site } : undefined;
  }

  /** 요청이 끝났거나 화면을 알 수 없게 됐다. `submitted` 면 저장하고, 어느 쪽이든 모두 버린다. */
  async function end(status?: LoginStatus): Promise<void> {
    if (over) return;
    over = true;
    const held = key;
    const last = password;
    const name = last && usernameAt(last.site);
    key = approved = unlocked = username = password = screen = undefined;
    if (status !== 'submitted' || !held || !last || name === undefined) return;
    try {
      await store.put(await sealAccount(held, last.site, { username: name, password: last.value }));
    } catch {
      // 저장하지 못해도 로그인은 됐다.
    }
  }

  return { offer, approve, hold: async () => void (await hold()), sent, end };
}

export type Remember = ReturnType<typeof createRemember>;
