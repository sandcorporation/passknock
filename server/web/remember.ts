// 요청 하나 동안의 저장·승인 판단. 푼 개인키와 값은 여기(메모리)에만 있고 요청이 끝나면 버린다.
import type { Bytes, FieldKind, FieldValues, LoginStatus, RequestBundle } from '@passknock/protocol';
import {
  ensureKeys,
  keysOf,
  openAccount,
  openKeys,
  sealAccount,
  unlock,
  type Account,
  type SavedKeys,
  type SavedRow,
  type SavedStore,
  type Site,
  type Vault,
} from './vault.ts';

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
  /** 지문을 대고 푼 개인키. 이 요청의 승인에만 쓴다. */
  let key: CryptoKey | undefined;
  /** 「모두 지우기」를 누른 횟수. 누르기 전에 띄운 지문 창의 결과는 적지 않는다. */
  let erased = 0;
  /** 「저장된 계정으로 로그인」을 누른 화면 */
  let approved: Site | undefined;
  /** 도는 중인 지문 창을 거두는 것. 창은 한 번에 하나다. */
  let prompting: AbortController | undefined;
  /** 지문 창이 도는 중에 요청의 값을 버렸다. 그 화면은 값을 내지 않는다. */
  let dropped = false;
  /** 이 요청에서 푼 저장값. 거절된 뒤에는 아이디만 남는다. */
  let unlocked: (Site & { username: string; password?: string }) | undefined;
  /** 낸 값. 비밀번호는 저장을 켜고 직접 친 것만 남긴다. 저장 칸이 없는 화면에서 다시 친 것은 값 없이 곳만 적는다. */
  let username: Given | undefined;
  let password: { site: Site; value?: string } | undefined;
  /** 저장을 켜고 비밀번호를 낸 곳. 저장 칸에서 끄거나 그 저장을 지우면 없어진다. */
  let wanted: Site | undefined;
  let sentPassword = false;
  let checked = true;
  let over = false;
  /** 쓰고 있는 저장. 저장하려던 것을 쓰지 못했으면 참이다. 지우는 쪽이 기다린다. */
  let missed = Promise.resolve(false);
  /** `saved` 는 이 화면에 쓸 저장값과 그것을 여는 데 드는 것 */
  let screen: { site: Site; kinds: FieldKind[]; saved?: { id: Bytes; keys: SavedKeys; row: SavedRow } } | undefined;

  const usernameAt = (site: Site): string | undefined =>
    username && same(username.site, site) ? username.value : same(unlocked, site) ? unlocked?.username : undefined;

  /** 떠 있는 지문 창을 거둔다. 거둔 것은 취소도 PRF 불가도 아니고, 다음 창은 막지 않는다. */
  function withdraw(): void {
    prompting?.abort();
  }

  /** `run` 이 띄우는 지문 창을 도는 동안 거둘 수 있게 한다. */
  async function prompt<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = (prompting = new AbortController());
    try {
      return await run(controller.signal);
    } finally {
      if (prompting === controller) prompting = undefined;
    }
  }

  /** 지문은 요청에 한 번만 묻는다. 늦게 온 결과는 들지 않는다. */
  async function privateKey(
    { id, keys }: { id: Bytes; keys: SavedKeys },
    signal: AbortSignal,
  ): Promise<CryptoKey | undefined> {
    if (key) return key;
    // 끝난 요청은 지문을 묻지 않는다.
    if (over) return undefined;
    const before = erased;
    const opened = await unlock(vault, { id }, signal);
    const held = opened && (await openKeys(opened.base, keys).catch(() => undefined));
    if (over || erased !== before) return undefined;
    key = held;
    return key;
  }

  /**
   * 「이 휴대폰에 저장」을 켜고 낼 때. 공개키가 없는 휴대폰만 지문을 묻고 키 쌍을 만든다.
   * 사용자가 누른 자리에서 바로 부른다.
   * 거짓이면 지문 창이 도는 중에 모두 지운 것이라, 낸 값에 저장하겠다는 뜻을 남기지 않는다.
   */
  async function hold(): Promise<boolean> {
    if (over) return true;
    const before = erased;
    // 끝났거나 모두 지운 뒤에 늦게 만든 패스키와 키 쌍은 적지 않는다.
    const changePasskey: SavedStore['changePasskey'] = (change) =>
      store.changePasskey((current) => (over || erased !== before ? undefined : change(current)));
    await prompt((signal) => ensureKeys({ ...vault, store: { ...store, changePasskey } }, signal));
    return erased === before;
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
    const keys = keysOf(passkey);
    const usable = keys && !refused && !kinds.includes('code');
    const row = usable ? await store.row(bundle.origin) : undefined;
    // 읽는 사이에 끝났으면 화면을 들지 않는다.
    if (over) return NOTHING;
    const saved = keys && row?.formOrigin === bundle.formOrigin ? { id: passkey!.id, keys, row } : undefined;
    screen = { site, kinds, ...(saved && { saved }) };

    const asksPassword = kinds.includes('password');
    const resumable =
      screen.saved && unlocked && same(approved, site) && same(unlocked, site) && !(asksPassword && sentPassword);
    const savable = asksPassword && (kinds.includes('username') || usernameAt(site) !== undefined);
    return {
      saved: screen.saved !== undefined,
      ...(resumable && { resume: pick(unlocked!, kinds) }),
      ...(savable && { keep: checked }),
      hide: true,
    };
  }

  /** 「저장된 계정으로 로그인」. 지문을 묻고 푼다. 취소하거나 못 풀면 undefined. */
  async function approve(): Promise<FieldValues | undefined> {
    const at = screen;
    const saved = at?.saved;
    if (!saved) return undefined;
    const held = await prompt((signal) => privateKey(saved, signal));
    if (!held) return undefined;
    const account = await openAccount(held, at.site, saved.row).catch(() => undefined);
    // 그 사이 끝났거나, 화면이 바뀌었거나, 지웠으면 승인으로 치지 않는다.
    if (!account || over || screen !== at || !at.saved) return undefined;
    approved = at.site;
    unlocked = { ...at.site, ...account };
    return pick(account, at.kinds);
  }

  /** 이 화면의 값을 낸다. `typed` 는 직접 친 화면이면 있고, `keep` 은 거기 보인 저장 칸의 상태다. */
  function sent(bundle: RequestBundle, values: FieldValues, typed?: { keep?: boolean }): void {
    if (over) return;
    const site = siteOf(bundle);
    const keep = typed?.keep;
    if (keep !== undefined) checked = keep;
    if (keep === false) wanted = undefined;
    if (values.username !== undefined) username = { value: values.username, site };
    if (values.password === undefined) return;
    sentPassword = true;
    if (keep) {
      wanted = site;
      password = { site, value: values.password };
    } else password = typed && wanted ? { site } : undefined;
  }

  /** 쓰지 못하면 참. 저장하지 못해도 로그인은 됐다. 남아 있는 공개키로 봉한다. */
  async function save(site: Site, account: Account): Promise<boolean> {
    try {
      const keys = keysOf(await store.passkey());
      if (!keys) return true;
      await store.put(await sealAccount(keys.publicKey, site, account));
      return false;
    } catch {
      return true;
    }
  }

  /**
   * 요청이 끝났거나 화면을 알 수 없게 됐다. `submitted` 면 저장하고, 어느 쪽이든 모두 버린다.
   * 저장을 켜고 낸 비밀번호가 `submitted` 인데 쓰이지 않았으면 참이다. 사용자가 지웠거나 등록이 풀려 버린 것은 치지 않는다.
   * 다시 불러도 앞서 시작한 저장이 끝난 뒤에 풀린다.
   */
  function end(status?: LoginStatus): Promise<boolean> {
    if (over) return missed;
    over = true;
    dropped = prompting !== undefined;
    withdraw();
    const last = password;
    const name = last && usernameAt(last.site);
    key = approved = unlocked = username = password = wanted = screen = undefined;
    if (status === 'submitted' && last) {
      missed =
        name !== undefined && last.value !== undefined
          ? save(last.site, { username: name, password: last.value })
          : Promise.resolve(true);
    }
    return missed;
  }

  /**
   * 사용자가 저장값을 지운다. 요청은 이어지고, `origin`(없으면 모두)의 값을 버려 지운 것이 되살아나지 않게 한다.
   * 쓰고 있던 저장이 끝난 뒤에 풀린다.
   */
  function forget(origin?: string): Promise<unknown> {
    const gone = (site?: Site) => site !== undefined && (origin === undefined || site.origin === origin);
    if (gone(password?.site)) password = undefined;
    if (gone(wanted)) wanted = undefined;
    if (gone(unlocked)) approved = unlocked = undefined;
    if (screen && gone(screen.site)) delete screen.saved;
    if (origin === undefined) {
      key = undefined;
      erased++;
      withdraw();
    }
    return missed;
  }

  return { offer, approve, hold, sent, end, forget, withdraw, dropped: () => dropped };
}

export type Remember = ReturnType<typeof createRemember>;

/** 등록이 풀렸다. 진행 중인 요청의 값과 키를 먼저 버려, 지운 뒤에 늦게 저장되지 않게 한다. */
export async function wipeSaved(store: SavedStore, memory: Remember | undefined): Promise<void> {
  await memory?.end();
  await store.clear();
}

/** 설정에서 지운다. `origin` 이 없으면 저장값, 패스키 정보, PRF 판정까지 모두. */
export async function removeSaved(store: SavedStore, memory: Remember | undefined, origin?: string): Promise<void> {
  await memory?.forget(origin);
  await (origin === undefined ? store.clear() : store.remove(origin));
}
