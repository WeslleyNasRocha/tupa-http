import { createHash, randomBytes } from "node:crypto";
import type { AuthConfig, KeyValueItem } from "../../shared/models";

export type OAuth2AuthConfig = Extract<AuthConfig, { type: "oauth2" }>;
export type PkceMethod = "S256" | "plain";

export interface BuildAuthorizationUrlOptions {
  state?: string;
  codeVerifier?: string;
  codeChallenge?: string;
  codeChallengeMethod?: PkceMethod;
  extraParams?: Record<string, string>;
}

export interface BuiltAuthorizationUrl {
  url: string;
  state?: string;
  codeVerifier?: string;
  codeChallenge?: string;
  codeChallengeMethod?: PkceMethod;
}

export interface OAuth2FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface OAuth2FetchResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  text(): Promise<string>;
  headers?: {
    get(name: string): string | null;
  };
}

export type OAuth2FetchFn = (
  input: string,
  init?: OAuth2FetchInit,
) => Promise<OAuth2FetchResponse>;

export interface OAuth2LogEntry {
  level: "info" | "warn" | "error";
  message: string;
  details?: Record<string, unknown>;
}

export type OAuth2Logger = (entry: OAuth2LogEntry) => void;

export interface OAuth2TokenRequestOptions {
  fetchFn?: OAuth2FetchFn;
  signal?: AbortSignal;
  now?: () => number;
  extraParams?: Record<string, string>;
  logger?: OAuth2Logger;
}

export interface OAuth2TokenSet {
  accessToken: string;
  tokenType: string;
  refreshToken?: string;
  scope?: string;
  idToken?: string;
  expiresIn?: number;
  obtainedAt: number;
  expiresAt?: number;
  raw?: Record<string, unknown>;
}

export interface AuthorizationCodeExchangeParams {
  code: string;
  codeVerifier?: string;
  redirectUri?: string;
}

export interface PasswordCredentialsOverride {
  username?: string;
  password?: string;
}

export interface SecretStorageBackend {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export interface OAuth2TokenKeyOptions {
  ownerId: string;
  environmentId?: string | null;
  saveTokenPerEnvironment?: boolean;
}

export interface OAuth2TokenStoreOptions {
  backend?: SecretStorageBackend;
  keyPrefix?: string;
  expirySkewSeconds?: number;
  now?: () => number;
}

export interface GetValidTokenOptions extends OAuth2TokenRequestOptions {
  forceRefresh?: boolean;
  skewSeconds?: number;
}

export class OAuth2Error extends Error {
  readonly status?: number;
  readonly oauthError?: string;
  readonly oauthErrorDescription?: string;
  readonly responseBody?: string;

  constructor(
    message: string,
    details?: {
      status?: number;
      oauthError?: string;
      oauthErrorDescription?: string;
      responseBody?: string;
    },
  ) {
    super(message);
    this.name = "OAuth2Error";
    this.status = details?.status;
    this.oauthError = details?.oauthError;
    this.oauthErrorDescription = details?.oauthErrorDescription;
    this.responseBody = details?.responseBody;
  }
}

export const DEFAULT_OAUTH2_EXPIRY_SKEW_SECONDS = 30;
const MIN_PKCE_VERIFIER_LENGTH = 43;
const MAX_PKCE_VERIFIER_LENGTH = 128;

/**
 * Generates a cryptographically random PKCE code_verifier per RFC 7636 §4.1.
 * Length must be an integer between 43 and 128 characters (default 64).
 */
export function generateCodeVerifier(length = 64): string {
  if (
    !Number.isInteger(length) ||
    length < MIN_PKCE_VERIFIER_LENGTH ||
    length > MAX_PKCE_VERIFIER_LENGTH
  ) {
    throw new RangeError(
      `PKCE code_verifier length must be an integer between ${MIN_PKCE_VERIFIER_LENGTH} and ${MAX_PKCE_VERIFIER_LENGTH} (received ${length})`,
    );
  }
  // Base64url alphabet [A-Za-z0-9_-] is a uniform subset of RFC 7636 unreserved chars.
  const byteLength = Math.ceil((length * 3) / 4);
  return randomBytes(byteLength).toString("base64url").slice(0, length);
}

/**
 * Derives a PKCE code_challenge from a code_verifier per RFC 7636 §4.2.
 * Supports "S256" (BASE64URL(SHA256(ASCII(verifier)))) and "plain".
 */
export function generateCodeChallenge(
  codeVerifier: string,
  method: PkceMethod = "S256",
): string {
  if (codeVerifier.length === 0) {
    throw new Error("PKCE code_verifier must not be empty");
  }
  if (method === "plain") {
    return codeVerifier;
  }
  return createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
}

function appendEnabledCustomParams(
  target: URLSearchParams,
  customParams?: KeyValueItem[],
  extraParams?: Record<string, string>,
): void {
  if (customParams) {
    for (const item of customParams) {
      if (!item.enabled) continue;
      const key = item.name.trim();
      if (key.length === 0) continue;
      target.set(key, item.value);
    }
  }
  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) {
      const trimmed = key.trim();
      if (trimmed.length === 0) continue;
      target.set(trimmed, value);
    }
  }
}

/**
 * Builds an OAuth 2.0 Authorization Endpoint URL for `authorization_code` (with optional PKCE)
 * or `implicit` grants.
 */
export function buildAuthorizationUrl(
  config: OAuth2AuthConfig,
  options: BuildAuthorizationUrlOptions = {},
): BuiltAuthorizationUrl {
  if (
    config.grantType !== "authorization_code" &&
    config.grantType !== "implicit"
  ) {
    throw new OAuth2Error(
      `buildAuthorizationUrl only supports "authorization_code" and "implicit" grants (received "${config.grantType}")`,
    );
  }

  const rawAuthUrl = config.authUrl?.trim();
  if (!rawAuthUrl) {
    throw new OAuth2Error("OAuth 2.0 authUrl is required to build an authorization URL");
  }

  const url = new URL(rawAuthUrl);
  const params = url.searchParams;

  params.set(
    "response_type",
    config.grantType === "authorization_code" ? "code" : "token",
  );
  params.set("client_id", config.clientId);

  const redirectUri = config.callbackUrl?.trim();
  if (redirectUri) {
    params.set("redirect_uri", redirectUri);
  }

  const scope = config.scope?.trim();
  if (scope) {
    params.set("scope", scope);
  }

  const state = (options.state ?? config.state)?.trim();
  if (state) {
    params.set("state", state);
  }

  const audience = config.audience?.trim();
  if (audience) {
    params.set("audience", audience);
  }

  const resource = config.resource?.trim();
  if (resource) {
    params.set("resource", resource);
  }

  let codeVerifier: string | undefined;
  let codeChallenge: string | undefined;
  let codeChallengeMethod: PkceMethod | undefined;

  const shouldUsePkce =
    config.grantType === "authorization_code" &&
    (Boolean(config.usePkce) ||
      Boolean(options.codeVerifier) ||
      Boolean(options.codeChallenge));

  if (shouldUsePkce) {
    codeChallengeMethod =
      options.codeChallengeMethod ?? config.pkceMethod ?? "S256";
    if (options.codeChallenge) {
      codeChallenge = options.codeChallenge;
      codeVerifier = options.codeVerifier;
    } else {
      codeVerifier = options.codeVerifier ?? generateCodeVerifier();
      codeChallenge = generateCodeChallenge(codeVerifier, codeChallengeMethod);
    }
    params.set("code_challenge", codeChallenge);
    params.set("code_challenge_method", codeChallengeMethod);
  }

  appendEnabledCustomParams(params, config.customParams, options.extraParams);

  return {
    url: url.toString(),
    ...(state ? { state } : {}),
    ...(codeVerifier ? { codeVerifier } : {}),
    ...(codeChallenge ? { codeChallenge } : {}),
    ...(codeChallengeMethod ? { codeChallengeMethod } : {}),
  };
}

function defaultFetch(
  input: string,
  init?: OAuth2FetchInit,
): Promise<OAuth2FetchResponse> {
  return globalThis.fetch(input, init);
}

function parseTokenPayload(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback for legacy form-encoded token responses (e.g. access_token=...&token_type=bearer)
    if (trimmed.includes("=")) {
      const form = new URLSearchParams(trimmed);
      const record: Record<string, unknown> = {};
      for (const [k, v] of form.entries()) {
        record[k] = v;
      }
      if (Object.keys(record).length > 0) {
        return record;
      }
    }
  }
  return {};
}

function parseExpiresIn(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const num = Number(value);
    if (Number.isFinite(num) && num >= 0) {
      return num;
    }
  }
  return undefined;
}

async function executeTokenRequest(
  config: OAuth2AuthConfig,
  grantParams: Record<string, string>,
  options: OAuth2TokenRequestOptions = {},
): Promise<OAuth2TokenSet> {
  const tokenUrl = config.tokenUrl.trim();
  if (!tokenUrl) {
    throw new OAuth2Error("OAuth 2.0 tokenUrl is required");
  }

  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(grantParams)) {
    form.set(key, value);
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  };

  if (config.clientAuth === "header") {
    const basicCreds = Buffer.from(
      `${config.clientId}:${config.clientSecret ?? ""}`,
      "utf8",
    ).toString("base64");
    headers["Authorization"] = `Basic ${basicCreds}`;
  } else {
    form.set("client_id", config.clientId);
    if (config.clientSecret !== undefined && config.clientSecret.length > 0) {
      form.set("client_secret", config.clientSecret);
    }
  }

  const scope = config.scope?.trim();
  if (scope && !form.has("scope")) {
    form.set("scope", scope);
  }

  const audience = config.audience?.trim();
  if (audience && !form.has("audience")) {
    form.set("audience", audience);
  }

  const resource = config.resource?.trim();
  if (resource && !form.has("resource")) {
    form.set("resource", resource);
  }

  const origin = config.origin?.trim();
  if (origin) {
    headers["Origin"] = origin;
  }

  appendEnabledCustomParams(form, config.customParams, options.extraParams);

  const grantType = grantParams["grant_type"] ?? config.grantType;
  options.logger?.({
    level: "info",
    message: `OAuth 2.0 token request (${grantType}) -> ${tokenUrl}`,
    details: {
      grantType,
      tokenUrl,
      clientAuth: config.clientAuth,
      hasOrigin: Boolean(origin),
    },
  });

  const fetchImpl = options.fetchFn ?? defaultFetch;
  const response = await fetchImpl(tokenUrl, {
    method: "POST",
    headers,
    body: form.toString(),
    signal: options.signal,
  });

  const rawText = await response.text();
  const payload = parseTokenPayload(rawText);

  const oauthError =
    typeof payload["error"] === "string" ? payload["error"] : undefined;
  const oauthErrorDescription =
    typeof payload["error_description"] === "string"
      ? payload["error_description"]
      : undefined;

  if (!response.ok || oauthError) {
    const detailText = oauthErrorDescription
      ? `${oauthError ?? "error"}: ${oauthErrorDescription}`
      : oauthError ?? `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
    options.logger?.({
      level: "error",
      message: `OAuth 2.0 token request failed (${grantType}): ${detailText}`,
      details: {
        status: response.status,
        oauthError,
        oauthErrorDescription,
      },
    });
    throw new OAuth2Error(`OAuth 2.0 token request failed: ${detailText}`, {
      status: response.status,
      oauthError,
      oauthErrorDescription,
      responseBody: rawText,
    });
  }

  const accessToken =
    typeof payload["access_token"] === "string" ? payload["access_token"] : "";
  if (accessToken.length === 0) {
    options.logger?.({
      level: "error",
      message: `OAuth 2.0 token response missing access_token (${grantType})`,
    });
    throw new OAuth2Error("OAuth 2.0 token response did not include an access_token", {
      status: response.status,
      responseBody: rawText,
    });
  }

  const now = options.now ?? Date.now;
  const obtainedAt = now();
  const expiresIn = parseExpiresIn(payload["expires_in"]);
  const expiresAt =
    expiresIn !== undefined ? obtainedAt + expiresIn * 1000 : undefined;

  const tokenType =
    typeof payload["token_type"] === "string" && payload["token_type"].trim().length > 0
      ? payload["token_type"].trim()
      : config.tokenPrefix ?? "Bearer";

  const refreshToken =
    typeof payload["refresh_token"] === "string" && payload["refresh_token"].length > 0
      ? payload["refresh_token"]
      : undefined;

  const returnedScope =
    typeof payload["scope"] === "string" && payload["scope"].length > 0
      ? payload["scope"]
      : undefined;

  const idToken =
    typeof payload["id_token"] === "string" && payload["id_token"].length > 0
      ? payload["id_token"]
      : undefined;

  options.logger?.({
    level: "info",
    message: `OAuth 2.0 token obtained (${grantType})`,
    details: {
      grantType,
      tokenType,
      expiresIn,
      hasRefreshToken: Boolean(refreshToken),
    },
  });

  return {
    accessToken,
    tokenType,
    ...(refreshToken ? { refreshToken } : {}),
    ...(returnedScope ? { scope: returnedScope } : {}),
    ...(idToken ? { idToken } : {}),
    ...(expiresIn !== undefined ? { expiresIn } : {}),
    obtainedAt,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    raw: payload,
  };
}

/**
 * Exchanges an authorization code (with optional PKCE code_verifier) for a token set.
 */
export async function exchangeAuthorizationCode(
  config: OAuth2AuthConfig,
  params: AuthorizationCodeExchangeParams,
  options: OAuth2TokenRequestOptions = {},
): Promise<OAuth2TokenSet> {
  if (!params.code) {
    throw new OAuth2Error("Authorization code is required");
  }

  const grantParams: Record<string, string> = {
    grant_type: "authorization_code",
    code: params.code,
  };

  const redirectUri = (params.redirectUri ?? config.callbackUrl)?.trim();
  if (redirectUri) {
    grantParams["redirect_uri"] = redirectUri;
  }

  if (params.codeVerifier) {
    grantParams["code_verifier"] = params.codeVerifier;
  }

  return executeTokenRequest(config, grantParams, options);
}

/**
 * Requests an access token using the `client_credentials` grant.
 */
export async function requestClientCredentialsToken(
  config: OAuth2AuthConfig,
  options: OAuth2TokenRequestOptions = {},
): Promise<OAuth2TokenSet> {
  return executeTokenRequest(
    config,
    { grant_type: "client_credentials" },
    options,
  );
}

/**
 * Requests an access token using the Resource Owner Password Credentials (`password`) grant.
 */
export async function requestPasswordToken(
  config: OAuth2AuthConfig,
  credentials?: PasswordCredentialsOverride,
  options: OAuth2TokenRequestOptions = {},
): Promise<OAuth2TokenSet> {
  const username = credentials?.username ?? config.username ?? "";
  const password = credentials?.password ?? config.password ?? "";
  if (username.length === 0) {
    throw new OAuth2Error("Username is required for OAuth 2.0 password grant");
  }

  return executeTokenRequest(
    config,
    {
      grant_type: "password",
      username,
      password,
    },
    options,
  );
}

/**
 * Refreshes an expired access token using a `refresh_token`.
 * Preserves the original refresh token if the server does not rotate/return a new one.
 */
export async function refreshAccessToken(
  config: OAuth2AuthConfig,
  refreshToken: string,
  options: OAuth2TokenRequestOptions = {},
): Promise<OAuth2TokenSet> {
  if (!refreshToken) {
    throw new OAuth2Error("Refresh token is required");
  }

  const tokenSet = await executeTokenRequest(
    config,
    {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    },
    options,
  );

  if (!tokenSet.refreshToken) {
    return {
      ...tokenSet,
      refreshToken,
    };
  }
  return tokenSet;
}

/**
 * Formats an Authorization header value for an OAuth 2.0 token using the configured prefix.
 */
export function formatOAuth2AuthorizationHeader(
  token: Pick<OAuth2TokenSet, "accessToken" | "tokenType">,
  tokenPrefix?: string,
): string {
  const prefix = (
    tokenPrefix !== undefined ? tokenPrefix : token.tokenType || "Bearer"
  ).trim();
  return prefix.length > 0 ? `${prefix} ${token.accessToken}` : token.accessToken;
}

/**
 * In-memory `SecretStorageBackend` implementation suitable for tests, CLI runs, and ephemeral sessions.
 */
export class InMemorySecretStorage implements SecretStorageBackend {
  private readonly storeMap = new Map<string, string>();

  async get(key: string): Promise<string | undefined> {
    return this.storeMap.get(key);
  }

  async store(key: string, value: string): Promise<void> {
    this.storeMap.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.storeMap.delete(key);
  }

  keys(): string[] {
    return Array.from(this.storeMap.keys());
  }

  clear(): void {
    this.storeMap.clear();
  }
}

/**
 * Token cache & auto-refresh manager backed by an in-memory store or VS Code `SecretStorage`.
 * Supports per-environment token isolation (`saveTokenPerEnvironment`).
 */
export class OAuth2TokenStore {
  private readonly backend: SecretStorageBackend;
  private readonly keyPrefix: string;
  private readonly expirySkewSeconds: number;
  private readonly now: () => number;

  constructor(options: OAuth2TokenStoreOptions = {}) {
    this.backend = options.backend ?? new InMemorySecretStorage();
    this.keyPrefix = options.keyPrefix ?? "tupaHttp.oauth2.token";
    this.expirySkewSeconds =
      options.expirySkewSeconds ?? DEFAULT_OAUTH2_EXPIRY_SKEW_SECONDS;
    this.now = options.now ?? Date.now;
  }

  buildKey(keyOpts: OAuth2TokenKeyOptions): string {
    const owner = keyOpts.ownerId.trim();
    if (keyOpts.saveTokenPerEnvironment) {
      const envSegment =
        keyOpts.environmentId && keyOpts.environmentId.trim().length > 0
          ? keyOpts.environmentId.trim()
          : "__none__";
      return `${this.keyPrefix}:${owner}:env:${envSegment}`;
    }
    return `${this.keyPrefix}:${owner}`;
  }

  async getToken(
    keyOpts: OAuth2TokenKeyOptions,
  ): Promise<OAuth2TokenSet | undefined> {
    const key = this.buildKey(keyOpts);
    const raw = await this.backend.get(key);
    if (!raw) {
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        typeof (parsed as Record<string, unknown>)["accessToken"] === "string"
      ) {
        return parsed as OAuth2TokenSet;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  async saveToken(
    keyOpts: OAuth2TokenKeyOptions,
    token: OAuth2TokenSet,
  ): Promise<void> {
    const key = this.buildKey(keyOpts);
    await this.backend.store(key, JSON.stringify(token));
  }

  async deleteToken(keyOpts: OAuth2TokenKeyOptions): Promise<void> {
    const key = this.buildKey(keyOpts);
    await this.backend.delete(key);
  }

  isTokenExpired(token: OAuth2TokenSet, skewSeconds?: number): boolean {
    if (token.expiresAt === undefined) {
      return false;
    }
    const skewMs = (skewSeconds ?? this.expirySkewSeconds) * 1000;
    return this.now() >= token.expiresAt - skewMs;
  }

  /**
   * Returns a valid cached token, automatically refreshing an expired (or within skew buffer)
   * token when `config.autoRefresh` is not explicitly `false` (or when `forceRefresh` is true).
   */
  async getValidToken(
    keyOpts: OAuth2TokenKeyOptions,
    config: OAuth2AuthConfig,
    options: GetValidTokenOptions = {},
  ): Promise<OAuth2TokenSet | undefined> {
    const cached = await this.getToken(keyOpts);
    const requestOptions: OAuth2TokenRequestOptions = {
      ...options,
      now: options.now ?? this.now,
    };

    if (
      cached &&
      !options.forceRefresh &&
      !this.isTokenExpired(cached, options.skewSeconds)
    ) {
      return cached;
    }

    const canAutoRefresh = options.forceRefresh || config.autoRefresh !== false;
    if (!canAutoRefresh) {
      return undefined;
    }

    if (cached?.refreshToken) {
      const refreshed = await refreshAccessToken(
        config,
        cached.refreshToken,
        requestOptions,
      );
      await this.saveToken(keyOpts, refreshed);
      return refreshed;
    }

    if (config.grantType === "client_credentials") {
      const fresh = await requestClientCredentialsToken(config, requestOptions);
      await this.saveToken(keyOpts, fresh);
      return fresh;
    }

    if (config.grantType === "password" && config.username) {
      const fresh = await requestPasswordToken(config, undefined, requestOptions);
      await this.saveToken(keyOpts, fresh);
      return fresh;
    }

    return undefined;
  }
}
