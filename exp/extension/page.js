// 전용 탭의 ISOLATED world 에 주입하는 칸 찾기·입력 코드.
globalThis.__pk ??= (() => {
  const USER_HINT = /user|e-?mail|login|account|phone|(^|[^a-z])id([^a-z]|$)|loginid|아이디|이메일|전화/i;
  const OTP_HINT = /otp|one.?time|verification|인증/i;
  const BUTTON_TEXT = /로그인|log ?in|sign ?in|다음|next|확인|continue|계속/i;
  const BUTTON_SKIP = /sign ?up|회원가입|passkey|패스키|qr|google|apple|github/i;

  function all(selector, root = document) {
    const out = [...root.querySelectorAll(selector)];
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) out.push(...all(selector, el.shadowRoot));
    }
    return out;
  }

  function visible(el) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.opacity !== '0' && !el.disabled && !el.readOnly;
  }

  const hint = (el) =>
    [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.autocomplete, el.labels?.[0]?.textContent]
      .filter(Boolean)
      .join(' ');

  function find() {
    const inputs = all('input').filter(
      (el) => ['text', 'email', 'tel', 'password', 'number', ''].includes(el.getAttribute('type') ?? '') && visible(el),
    );
    const fields = {};
    const boxes = inputs.filter((el) => el.maxLength === 1);
    if (boxes.length >= 4) fields.otp = boxes;
    else {
      const otp = inputs.find((el) => el.type !== 'password' && (el.autocomplete === 'one-time-code' || OTP_HINT.test(hint(el))));
      if (otp) fields.otp = [otp];
    }
    const rest = inputs.filter((el) => !fields.otp?.includes(el));
    const password = rest.find((el) => el.type === 'password');
    if (password) fields.password = [password];
    const texts = rest.filter((el) => el.type !== 'password');
    const user =
      texts.find((el) => /username|email/.test(el.autocomplete)) ??
      texts.find((el) => el.type === 'email' || USER_HINT.test(hint(el))) ??
      (password ? texts[0] : undefined);
    if (user) fields.user = [user];
    return fields;
  }

  function findButton(fields) {
    const anchor = fields.password?.[0] ?? fields.user?.[0] ?? fields.otp?.[0];
    const label = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
    const usable = (el) => visible(el) && !BUTTON_SKIP.test(label(el));
    const form = anchor?.form;
    if (form) {
      const submit = [...form.elements].find(
        (el) => el.type === 'submit' && (el.tagName === 'BUTTON' || el.tagName === 'INPUT') && usable(el),
      );
      if (submit) return submit;
    }
    const buttons = all('button, input[type=submit], input[type=button], [role=button], a[class*=btn]').filter(usable);
    return buttons.find((el) => BUTTON_TEXT.test(label(el)));
  }

  function setValue(el, value) {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const signature = (fields) => {
    const kinds = Object.keys(fields).sort().join('+');
    return kinds && `${kinds}@${location.pathname}`;
  };

  // prev 와 다른 화면이 될 때까지 DOM 변화를 기다린다. prev 가 null 이면 칸이 나타날 때까지.
  function waitFields(prev, timeoutMs) {
    return new Promise((resolve) => {
      let timer;
      const observer = new MutationObserver(check);
      function done(result) {
        observer.disconnect();
        clearTimeout(timer);
        resolve(result);
      }
      function check() {
        const fields = find();
        const sig = signature(fields);
        if (prev === null ? sig : sig !== prev) done({ fields, sig });
      }
      observer.observe(document, { childList: true, subtree: true, attributes: true });
      timer = setTimeout(() => done({ timeout: true }), timeoutMs);
      check();
    });
  }

  async function step(prev, values) {
    const { fields, sig, timeout } = await waitFields(prev, 5000);
    if (timeout) return { timeout: true };
    if (!sig) return { done: true };
    for (const [kind, els] of Object.entries(fields)) {
      if (kind === 'otp' && els.length > 1) els.forEach((el, i) => setValue(el, values.otp[i] ?? ''));
      else setValue(els[0], values[kind]);
    }
    const button = findButton(fields);
    if (button) setTimeout(() => button.click(), 0);
    return { sig, kinds: Object.keys(fields), clicked: Boolean(button), opener: window.opener !== null };
  }

  // 공개 로그인 화면 점검용: 'test' 를 넣고 바로 비운다. 누르지 않는다.
  async function inspect(timeoutMs) {
    const { fields } = await waitFields(null, timeoutMs);
    const info = { url: location.origin + location.pathname, title: document.title, status: performance.getEntriesByType('navigation')[0]?.responseStatus, kinds: [], filled: {}, button: null };
    if (!fields) return info;
    for (const [kind, els] of Object.entries(fields)) {
      info.kinds.push(kind);
      setValue(els[0], 'test');
      const accepted = els[0].value === 'test';
      setValue(els[0], '');
      info.filled[kind] = { accepted, cleared: els[0].value === '' };
    }
    const button = findButton(fields);
    if (button) info.button = (button.innerText || button.value || button.tagName).trim().slice(0, 30);
    return info;
  }

  return { step, inspect };
})();
