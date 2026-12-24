// OIDC 로그인(discovery·PKCE·nonce·state). 토큰과 서명 검증은 openid-client 가 한다.
import * as client from 'openid-client';
import type { OidcConfig } from './config.ts';

/** 한 번의 로그인 시도가 돌아올 때까지 서버가 쥐는 값 */
export interface LoginAttempt {
  state: string;
  nonce: string;
  verifier: string;
}

interface Claims {
  sub: string;
  email?: unknown;
  email_verified?: unknown;
}

function isAllowed(allowedUsers: string[], { sub, email, email_verified }: Claims): boolean {
  return allowedUsers.some((user) =>
    user.includes('@')
      ? email_verified === true && typeof email === 'string' && email.toLowerCase() === user.toLowerCase()
      : sub === user,
  );
}

/** 제공자가 알린 방식을 따른다. 알리지 않으면 표준 기본값인 basic 이다. */
function clientSecret(secret: string): client.ClientAuth {
  const basic = client.ClientSecretBasic(secret);
  const post = client.ClientSecretPost(secret);
  return (server, metadata, body, headers) => {
    const methods = server.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
    const authenticate = methods.includes('client_secret_basic') ? basic : post;
    authenticate(server, metadata, body, headers);
  };
}

export class OidcLogin {
  readonly #config: OidcConfig;
  readonly #redirectUri: string;
  readonly #closing: AbortSignal;
  #discovered: Promise<client.Configuration> | undefined;

  constructor(config: OidcConfig, redirectUri: string, closing: AbortSignal) {
    this.#config = config;
    this.#redirectUri = redirectUri;
    this.#closing = closing;
  }

  async begin(): Promise<{ attempt: LoginAttempt; url: URL }> {
    const configuration = await this.#configuration();
    const attempt = {
      state: client.randomState(),
      nonce: client.randomNonce(),
      verifier: client.randomPKCECodeVerifier(),
    };
    const url = client.buildAuthorizationUrl(configuration, {
      redirect_uri: this.#redirectUri,
      scope: 'openid email',
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(attempt.verifier),
      code_challenge_method: 'S256',
    });
    return { attempt, url };
  }

  /** 허용한 사용자면 참. state·nonce·서명·PKCE 가 어긋나면 던진다. */
  async finish(query: string, attempt: LoginAttempt): Promise<boolean> {
    const configuration = await this.#configuration();
    const callback = new URL(this.#redirectUri);
    callback.search = query;
    const tokens = await client.authorizationCodeGrant(configuration, callback, {
      expectedState: attempt.state,
      expectedNonce: attempt.nonce,
      pkceCodeVerifier: attempt.verifier,
      idTokenExpected: true,
    });
    const claims = tokens.claims()!;
    const { allowedUsers } = this.#config;
    if (isAllowed(allowedUsers, claims)) return true;
    // 이메일을 ID 토큰에 싣지 않는 제공자가 있다.
    const askUserInfo =
      allowedUsers.some((user) => user.includes('@')) && configuration.serverMetadata().userinfo_endpoint;
    if (!askUserInfo) return false;
    return isAllowed(allowedUsers, await client.fetchUserInfo(configuration, tokens.access_token, claims.sub));
  }

  /** 처음 로그인할 때 찾고, 실패하면 다음 로그인에서 다시 찾는다. */
  #configuration(): Promise<client.Configuration> {
    this.#discovered ??= this.#discover().catch((error: unknown) => {
      this.#discovered = undefined;
      throw error;
    });
    return this.#discovered;
  }

  #discover(): Promise<client.Configuration> {
    const { issuer, clientId, clientSecret: secret } = this.#config;
    return client.discovery(issuer, clientId, undefined, clientSecret(secret), {
      execute: [
        // 끄면 토큰 종점의 TLS 만 믿고 ID 토큰의 서명을 보지 않는다.
        client.enableNonRepudiationChecks,
        ...(issuer.protocol === 'http:' ? [client.allowInsecureRequests] : []),
      ],
      [client.customFetch]: (url, options) =>
        fetch(url, {
          ...options,
          // 라이브러리의 본문 타입(Uint8Array<ArrayBufferLike>)이 DOM 선언보다 넓다.
          body: options.body as BodyInit | null,
          signal: AbortSignal.any([this.#closing, ...(options.signal ? [options.signal] : [])]),
        }),
    });
  }
}
