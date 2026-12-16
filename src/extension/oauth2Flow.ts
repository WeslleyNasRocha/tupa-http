import * as crypto from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as vscode from "vscode";
import {
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  generateCodeChallenge,
  generateCodeVerifier,
  OAuth2TokenStore,
  requestClientCredentialsToken,
  requestPasswordToken,
  type OAuth2AuthConfig,
  type OAuth2Logger,
  type OAuth2TokenSet,
  type SecretStorageBackend,
} from "../core/auth/oauth2";
import type { EntityId } from "../shared/models";
import type { TupaOutputLogger } from "./output";

const CALLBACK_TIMEOUT_MS = 120_000;

export class VsCodeSecretStorageAdapter implements SecretStorageBackend {
  private readonly secrets: vscode.SecretStorage;

  constructor(secrets: vscode.SecretStorage) {
    this.secrets = secrets;
  }

  get(key: string): PromiseLike<string | undefined> {
    return this.secrets.get(key);
  }

  store(key: string, value: string): PromiseLike<void> {
    return this.secrets.store(key, value);
  }

  delete(key: string): PromiseLike<void> {
    return this.secrets.delete(key);
  }
}

export function createVsCodeOAuth2TokenStore(secrets: vscode.SecretStorage): OAuth2TokenStore {
  return new OAuth2TokenStore({
    backend: new VsCodeSecretStorageAdapter(secrets),
  });
}

function interpolateOAuth2Config(
  config: OAuth2AuthConfig,
  interpolate: (text: string) => string,
): OAuth2AuthConfig {
  return {
    ...config,
    authUrl: config.authUrl ? interpolate(config.authUrl) : undefined,
    tokenUrl: interpolate(config.tokenUrl),
    callbackUrl: config.callbackUrl ? interpolate(config.callbackUrl) : undefined,
    clientId: interpolate(config.clientId),
    clientSecret: config.clientSecret ? interpolate(config.clientSecret) : undefined,
    scope: config.scope ? interpolate(config.scope) : undefined,
    state: config.state ? interpolate(config.state) : undefined,
    audience: config.audience ? interpolate(config.audience) : undefined,
    resource: config.resource ? interpolate(config.resource) : undefined,
    origin: config.origin ? interpolate(config.origin) : undefined,
    username: config.username ? interpolate(config.username) : undefined,
    password: config.password ? interpolate(config.password) : undefined,
    tokenPrefix: config.tokenPrefix ? interpolate(config.tokenPrefix) : undefined,
    customParams: config.customParams?.map((item) => ({
      ...item,
      name: interpolate(item.name),
      value: interpolate(item.value),
    })),
  };
}

function isLoopbackCallbackUrl(callbackUrl: string | undefined): {
  isLoopback: boolean;
  host: string;
  port: number;
  pathname: string;
} {
  if (!callbackUrl || !callbackUrl.trim()) {
    return { isLoopback: true, host: "127.0.0.1", port: 0, pathname: "/callback" };
  }
  try {
    const parsed = new URL(callbackUrl.trim());
    const hostname = parsed.hostname.toLowerCase();
    if (
      parsed.protocol === "http:" &&
      (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1")
    ) {
      const port = parsed.port ? Number.parseInt(parsed.port, 10) : 0;
      return {
        isLoopback: true,
        host: hostname === "localhost" ? "127.0.0.1" : hostname,
        port: Number.isFinite(port) && port >= 0 ? port : 0,
        pathname: parsed.pathname || "/callback",
      };
    }
  } catch {
    // Non-URL callback
  }
  return { isLoopback: false, host: "127.0.0.1", port: 0, pathname: "/callback" };
}

function buildSuccessHtml(title: string, detail: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:460px;margin:64px auto;padding:20px;color:#1f2937;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;}</style>
</head>
<body><h2>${title}</h2><p>${detail}</p></body>
</html>`;
}

async function runLoopbackAuthCodeFlow(
  config: OAuth2AuthConfig,
  oauthLogger: OAuth2Logger,
  host: string,
  requestedPort: number,
  pathname: string,
): Promise<OAuth2TokenSet> {
  let resolveCallback!: (params: URLSearchParams) => void;
  let rejectCallback!: (err: Error) => void;
  const callbackPromise = new Promise<URLSearchParams>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${host}`);
    if (reqUrl.pathname === pathname || reqUrl.pathname === "/") {
      const errParam = reqUrl.searchParams.get("error");
      if (errParam) {
        const desc = reqUrl.searchParams.get("error_description") ?? errParam;
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(buildSuccessHtml("OAuth 2.0 Authorization Failed", desc));
        rejectCallback(new Error(`OAuth 2.0 authorization failed: ${desc}`));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        buildSuccessHtml(
          "Tupã HTTP — Authorization Complete",
          "Authorization code received. You can close this browser tab and return to VS Code.",
        ),
      );
      resolveCallback(reqUrl.searchParams);
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => resolve());
  });

  const addr = server.address() as AddressInfo | null;
  const actualPort = addr?.port ?? requestedPort;
  const effectiveCallbackUrl =
    config.callbackUrl && requestedPort > 0
      ? config.callbackUrl
      : `http://${host}:${actualPort}${pathname}`;

  const state = config.state?.trim() || crypto.randomBytes(16).toString("hex");
  const usePkce = Boolean(config.usePkce);
  const pkceMethod = config.pkceMethod ?? "S256";
  const codeVerifier = usePkce ? generateCodeVerifier(64) : undefined;
  const codeChallenge = codeVerifier ? generateCodeChallenge(codeVerifier, pkceMethod) : undefined;

  const built = buildAuthorizationUrl(
    { ...config, callbackUrl: effectiveCallbackUrl },
    {
      state,
      ...(codeVerifier ? { codeVerifier, codeChallenge, codeChallengeMethod: pkceMethod } : {}),
    },
  );

  try {
    const params = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Tupã HTTP: Waiting for OAuth 2.0 browser sign-in…",
        cancellable: true,
      },
      async (_progress, cancelToken) => {
        const opened = await vscode.env.openExternal(vscode.Uri.parse(built.url));
        if (!opened) {
          throw new Error("Could not open browser for OAuth 2.0 authorization URL.");
        }

        return await new Promise<URLSearchParams>((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error("Timed out waiting for OAuth 2.0 callback (2 minutes)."));
          }, CALLBACK_TIMEOUT_MS);

          cancelToken.onCancellationRequested(() => {
            clearTimeout(timer);
            reject(new Error("OAuth 2.0 authorization canceled by user."));
          });

          callbackPromise.then(
            (p) => {
              clearTimeout(timer);
              resolve(p);
            },
            (err) => {
              clearTimeout(timer);
              reject(err);
            },
          );
        });
      },
    );

    const returnedState = params.get("state");
    if (returnedState && returnedState !== state) {
      throw new Error("OAuth 2.0 state mismatch in callback.");
    }

    const code = params.get("code");
    if (!code) {
      throw new Error("OAuth 2.0 callback did not include an authorization code.");
    }

    return await exchangeAuthorizationCode(
      { ...config, callbackUrl: effectiveCallbackUrl },
      {
        code,
        ...(codeVerifier ? { codeVerifier } : {}),
        redirectUri: effectiveCallbackUrl,
      },
      { logger: oauthLogger },
    );
  } finally {
    server.close();
  }
}

async function runManualAuthCodeFlow(
  config: OAuth2AuthConfig,
  oauthLogger: OAuth2Logger,
): Promise<OAuth2TokenSet> {
  const state = config.state?.trim() || crypto.randomBytes(16).toString("hex");
  const usePkce = Boolean(config.usePkce);
  const pkceMethod = config.pkceMethod ?? "S256";
  const codeVerifier = usePkce ? generateCodeVerifier(64) : undefined;
  const codeChallenge = codeVerifier ? generateCodeChallenge(codeVerifier, pkceMethod) : undefined;

  const built = buildAuthorizationUrl(config, {
    state,
    ...(codeVerifier ? { codeVerifier, codeChallenge, codeChallengeMethod: pkceMethod } : {}),
  });

  await vscode.env.openExternal(vscode.Uri.parse(built.url));

  const pasted = await vscode.window.showInputBox({
    prompt: "Paste the redirected callback URL (or the authorization code)",
    placeHolder: "https://your-app/callback?code=...&state=...",
    ignoreFocusOut: true,
  });

  if (!pasted?.trim()) {
    throw new Error("OAuth 2.0 authorization canceled.");
  }

  let code = pasted.trim();
  if (/^https?:\/\//i.test(code)) {
    const parsed = new URL(code);
    const errParam = parsed.searchParams.get("error");
    if (errParam) {
      throw new Error(
        `OAuth 2.0 error: ${parsed.searchParams.get("error_description") ?? errParam}`,
      );
    }
    const extracted = parsed.searchParams.get("code");
    if (!extracted) {
      throw new Error("No 'code' query parameter found in the pasted callback URL.");
    }
    code = extracted;
  }

  return exchangeAuthorizationCode(
    config,
    {
      code,
      ...(codeVerifier ? { codeVerifier } : {}),
      redirectUri: config.callbackUrl,
    },
    { logger: oauthLogger },
  );
}

async function runImplicitFlow(config: OAuth2AuthConfig): Promise<OAuth2TokenSet> {
  const state = config.state?.trim() || crypto.randomBytes(16).toString("hex");
  const built = buildAuthorizationUrl(config, { state });
  await vscode.env.openExternal(vscode.Uri.parse(built.url));

  const pasted = await vscode.window.showInputBox({
    prompt: "Paste the redirected callback URL containing #access_token=... (or raw access token)",
    placeHolder: "https://your-app/callback#access_token=...&token_type=Bearer&expires_in=3600",
    ignoreFocusOut: true,
  });

  if (!pasted?.trim()) {
    throw new Error("OAuth 2.0 implicit flow canceled.");
  }

  const trimmed = pasted.trim();
  const now = Date.now();

  if (trimmed.includes("#") || trimmed.includes("access_token=")) {
    const fragment = trimmed.includes("#")
      ? trimmed.slice(trimmed.indexOf("#") + 1)
      : trimmed.includes("?")
        ? trimmed.slice(trimmed.indexOf("?") + 1)
        : trimmed;
    const params = new URLSearchParams(fragment);
    const errParam = params.get("error");
    if (errParam) {
      throw new Error(`OAuth 2.0 error: ${params.get("error_description") ?? errParam}`);
    }
    const accessToken = params.get("access_token");
    if (!accessToken) {
      throw new Error("No access_token found in the redirected URL.");
    }
    const tokenType = params.get("token_type") || config.tokenPrefix || "Bearer";
    const expiresInRaw = params.get("expires_in");
    const expiresIn = expiresInRaw ? Number(expiresInRaw) : undefined;
    const expiresAt =
      expiresIn !== undefined && Number.isFinite(expiresIn)
        ? now + expiresIn * 1000
        : undefined;
    const scope = params.get("scope") || config.scope || undefined;

    return {
      accessToken,
      tokenType,
      ...(scope ? { scope } : {}),
      ...(expiresIn !== undefined && Number.isFinite(expiresIn) ? { expiresIn } : {}),
      obtainedAt: now,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    };
  }

  return {
    accessToken: trimmed,
    tokenType: config.tokenPrefix || "Bearer",
    obtainedAt: now,
  };
}

export interface AcquireOAuth2TokenOptions {
  ownerId: EntityId;
  config: OAuth2AuthConfig;
  environmentId: EntityId | null;
  saveTokenPerEnvironment: boolean;
  tokenStore: OAuth2TokenStore;
  logger: TupaOutputLogger;
  interpolate?: (text: string) => string;
}

/**
 * Runs the configured OAuth 2.0 grant flow and persists the resulting token set
 * securely in VS Code `SecretStorage` via `OAuth2TokenStore`.
 */
export async function acquireOAuth2Token(
  options: AcquireOAuth2TokenOptions,
): Promise<OAuth2TokenSet> {
  const interpolate = options.interpolate ?? ((text: string) => text);
  const resolvedConfig = interpolateOAuth2Config(options.config, interpolate);

  const oauthLogger: OAuth2Logger = (entry) => {
    if (entry.level === "error") {
      options.logger.error(entry.message);
    } else {
      options.logger.info(entry.message);
    }
  };

  let token: OAuth2TokenSet;

  switch (resolvedConfig.grantType) {
    case "client_credentials":
      token = await requestClientCredentialsToken(resolvedConfig, { logger: oauthLogger });
      break;

    case "password":
      token = await requestPasswordToken(resolvedConfig, undefined, { logger: oauthLogger });
      break;

    case "authorization_code": {
      const loopback = isLoopbackCallbackUrl(resolvedConfig.callbackUrl);
      if (loopback.isLoopback) {
        token = await runLoopbackAuthCodeFlow(
          resolvedConfig,
          oauthLogger,
          loopback.host,
          loopback.port,
          loopback.pathname,
        );
      } else {
        token = await runManualAuthCodeFlow(resolvedConfig, oauthLogger);
      }
      break;
    }

    case "implicit":
      token = await runImplicitFlow(resolvedConfig);
      break;

    default:
      throw new Error(`Unsupported OAuth 2.0 grant type: ${String(resolvedConfig.grantType)}`);
  }

  await options.tokenStore.saveToken(
    {
      ownerId: options.ownerId,
      environmentId: options.environmentId,
      saveTokenPerEnvironment: options.saveTokenPerEnvironment,
    },
    token,
  );

  options.logger.info(
    `Stored OAuth 2.0 token in VS Code SecretStorage (owner: ${options.ownerId}, perEnv: ${options.saveTokenPerEnvironment}).`,
  );

  return token;
}
