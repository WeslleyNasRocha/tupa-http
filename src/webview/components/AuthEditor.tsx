import React, { useEffect, useState } from "react";
import type {
  AuthConfig,
  EntityId,
  InheritedAuthSummary,
  OAuth2GrantType,
} from "../../shared/models";
import { rpcCall } from "../hooks/useVsCodeRpc";

interface AuthEditorProps {
  auth: AuthConfig;
  onChange: (next: AuthConfig) => void;
  allowInherit?: boolean;
  inheritedSummary?: InheritedAuthSummary;
  onOpenInheritedSettings?: (kind: "collection" | "folder", id: string) => void;
  ownerId?: EntityId;
  collectionId?: EntityId | null;
}

interface OAuth2Status {
  hasToken: boolean;
  expired?: boolean;
  expiresAt?: number;
  scope?: string;
}

function formatExpiryLabel(expiresAt?: number, expired?: boolean): string {
  if (expired) return "Token expired (will auto-refresh if enabled)";
  if (!expiresAt) return "Cached token active";
  const remainingSec = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  if (remainingSec === 0) return "Token expired";
  if (remainingSec < 60) return `Valid (${remainingSec}s remaining)`;
  const mins = Math.floor(remainingSec / 60);
  if (mins < 60) return `Valid (${mins}m remaining)`;
  const hrs = Math.floor(mins / 60);
  return `Valid (${hrs}h ${mins % 60}m remaining)`;
}

export const AuthEditor: React.FC<AuthEditorProps> = ({
  auth,
  onChange,
  allowInherit = true,
  inheritedSummary,
  onOpenInheritedSettings,
  ownerId,
  collectionId,
}) => {
  const [revealSecret, setRevealSecret] = useState(false);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);
  const [oauthStatus, setOauthStatus] = useState<OAuth2Status | null>(null);

  useEffect(() => {
    if (auth.type !== "oauth2" || !ownerId) {
      setOauthStatus(null);
      return;
    }
    let active = true;
    rpcCall<OAuth2Status>({
      type: "auth/oauth2GetStatus",
      ownerId,
    })
      .then((status) => {
        if (active) setOauthStatus(status);
      })
      .catch(() => {
        // ignore
      });
    return () => {
      active = false;
    };
  }, [auth.type, ownerId]);

  const handleTypeChange = (nextType: string): void => {
    setOauthError(null);
    setOauthNotice(null);
    switch (nextType) {
      case "inherit":
        onChange({ type: "inherit" });
        break;
      case "none":
        onChange({ type: "none" });
        break;
      case "basic":
        onChange({
          type: "basic",
          username: auth.type === "basic" ? auth.username : "",
          password: auth.type === "basic" ? auth.password : "",
        });
        break;
      case "bearer":
        onChange({
          type: "bearer",
          token: auth.type === "bearer" ? auth.token : "",
          prefix: auth.type === "bearer" ? auth.prefix : "Bearer",
        });
        break;
      case "apiKey":
        onChange({
          type: "apiKey",
          key: auth.type === "apiKey" ? auth.key : "X-API-Key",
          value: auth.type === "apiKey" ? auth.value : "",
          addTo: auth.type === "apiKey" ? auth.addTo : "header",
        });
        break;
      case "oauth2":
        onChange(
          auth.type === "oauth2"
            ? auth
            : {
                type: "oauth2",
                grantType: "authorization_code",
                authUrl: "",
                tokenUrl: "",
                callbackUrl: "http://127.0.0.1:0/callback",
                clientId: "",
                clientSecret: "",
                scope: "",
                usePkce: true,
                pkceMethod: "S256",
                clientAuth: "header",
                tokenPrefix: "Bearer",
                autoRefresh: true,
              },
        );
        break;
      case "awsSigV4":
        onChange(
          auth.type === "awsSigV4"
            ? auth
            : {
                type: "awsSigV4",
                accessKey: "",
                secretKey: "",
                sessionToken: "",
                region: "us-east-1",
                service: "execute-api",
                addAuthTo: "header",
              },
        );
        break;
      case "digest":
        onChange(
          auth.type === "digest"
            ? auth
            : {
                type: "digest",
                username: "",
                password: "",
                realm: "",
                algorithm: "MD5",
              },
        );
        break;
      case "ntlm":
        onChange(
          auth.type === "ntlm"
            ? auth
            : {
                type: "ntlm",
                username: "",
                password: "",
                domain: "",
                workstation: "",
              },
        );
        break;
    }
  };

  const handleGetOAuth2Token = async (): Promise<void> => {
    if (auth.type !== "oauth2" || !ownerId) return;
    setOauthLoading(true);
    setOauthError(null);
    setOauthNotice(null);
    try {
      const res = await rpcCall<{
        accessToken: string;
        tokenType: string;
        expiresAt?: number;
        scope?: string;
        hasRefreshToken: boolean;
      }>({
        type: "auth/oauth2GetToken",
        ownerId,
        auth,
        collectionId,
      });
      setOauthStatus({
        hasToken: true,
        expired: false,
        expiresAt: res.expiresAt,
        scope: res.scope,
      });
      setOauthNotice(
        `Token stored securely in VS Code SecretStorage${res.hasRefreshToken ? " (with refresh token)" : ""}.`,
      );
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : String(err));
    } finally {
      setOauthLoading(false);
    }
  };

  const handleClearOAuth2Token = async (): Promise<void> => {
    if (!ownerId) return;
    setOauthError(null);
    setOauthNotice(null);
    try {
      await rpcCall({ type: "auth/oauth2ClearToken", ownerId });
      setOauthStatus({ hasToken: false });
      setOauthNotice("Cached OAuth 2.0 token cleared.");
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="tupa-form-grid">
        <label className="tupa-form-label" htmlFor="tupa-auth-type">
          Auth Type
        </label>
        <select
          id="tupa-auth-type"
          className="tupa-input"
          value={auth.type}
          onChange={(e) => handleTypeChange(e.target.value)}
        >
          {allowInherit && <option value="inherit">Inherit from Parent</option>}
          <option value="none">None</option>
          <option value="basic">Basic Auth</option>
          <option value="bearer">Bearer Token</option>
          <option value="apiKey">API Key</option>
          <option value="oauth2">OAuth 2.0</option>
          <option value="awsSigV4">AWS Signature v4</option>
          <option value="digest">Digest Auth</option>
          <option value="ntlm">NTLM Auth</option>
        </select>
      </div>

      {auth.type === "inherit" && inheritedSummary && (
        <div className="tupa-banner">
          <span>
            Inheriting <strong>{inheritedSummary.authType.toUpperCase()}</strong> auth from{" "}
            <strong>{inheritedSummary.sourceLabel}</strong>.
          </span>
          {inheritedSummary.sourceKind &&
            inheritedSummary.sourceId &&
            onOpenInheritedSettings && (
              <button
                type="button"
                className="tupa-link-btn"
                onClick={() =>
                  onOpenInheritedSettings(
                    inheritedSummary.sourceKind!,
                    inheritedSummary.sourceId!,
                  )
                }
              >
                Open Parent Settings
              </button>
            )}
        </div>
      )}

      {auth.type === "none" && (
        <div style={{ color: "var(--tupa-muted)", fontSize: 12 }}>
          No authentication headers or parameters will be attached to this request.
        </div>
      )}

      {auth.type === "basic" && (
        <div className="tupa-form-grid">
          <label className="tupa-form-label">Username</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.username}
            placeholder="{{username}}"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, username: e.target.value })}
          />
          <label className="tupa-form-label">Password</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              type={revealSecret ? "text" : "password"}
              className="tupa-input mono"
              value={auth.password}
              placeholder="{{password}} (empty allowed)"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, password: e.target.value })}
            />
            <button
              type="button"
              className="tupa-btn tupa-btn-secondary tupa-btn-sm"
              onClick={() => setRevealSecret((v) => !v)}
            >
              {revealSecret ? "Hide" : "Show"}
            </button>
          </div>
        </div>
      )}

      {auth.type === "bearer" && (
        <div className="tupa-form-grid" style={{ alignItems: "start" }}>
          <label className="tupa-form-label" style={{ paddingTop: 6 }}>
            Prefix
          </label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.prefix ?? "Bearer"}
            placeholder="Bearer (leave empty for raw token)"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, prefix: e.target.value })}
          />
          <label className="tupa-form-label" style={{ paddingTop: 6 }}>
            Token
          </label>
          <textarea
            className="tupa-textarea"
            style={{ minHeight: 84 }}
            value={auth.token}
            placeholder="{{accessToken}}"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, token: e.target.value })}
          />
        </div>
      )}

      {auth.type === "apiKey" && (
        <div className="tupa-form-grid">
          <label className="tupa-form-label">Key Name</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.key}
            placeholder="X-API-Key"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, key: e.target.value })}
          />
          <label className="tupa-form-label">Value</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              type={revealSecret ? "text" : "password"}
              className="tupa-input mono"
              value={auth.value}
              placeholder="{{apiKey}}"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, value: e.target.value })}
            />
            <button
              type="button"
              className="tupa-btn tupa-btn-secondary tupa-btn-sm"
              onClick={() => setRevealSecret((v) => !v)}
            >
              {revealSecret ? "Hide" : "Show"}
            </button>
          </div>
          <label className="tupa-form-label">Add To</label>
          <select
            className="tupa-input"
            value={auth.addTo}
            onChange={(e) =>
              onChange({
                ...auth,
                addTo: e.target.value === "query" ? "query" : "header",
              })
            }
          >
            <option value="header">Header</option>
            <option value="query">Query Parameter</option>
          </select>
        </div>
      )}

      {auth.type === "oauth2" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {/* Token action bar */}
          <div
            className="tupa-banner"
            style={{ flexWrap: "wrap", gap: 8, alignItems: "center" }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="tupa-btn tupa-btn-sm"
                disabled={oauthLoading || !ownerId}
                onClick={() => void handleGetOAuth2Token()}
              >
                {oauthLoading ? "Authorizing…" : "Get New Token"}
              </button>
              <button
                type="button"
                className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                disabled={oauthLoading || !ownerId || !oauthStatus?.hasToken}
                onClick={() => void handleClearOAuth2Token()}
              >
                Clear Token
              </button>
            </div>
            <span style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
              {oauthStatus?.hasToken
                ? formatExpiryLabel(oauthStatus.expiresAt, oauthStatus.expired)
                : "No cached token"}
            </span>
          </div>

          {oauthError && (
            <div className="tupa-banner error" role="alert">
              <span>{oauthError}</span>
            </div>
          )}

          {oauthNotice && !oauthError && (
            <div className="tupa-banner" role="status" style={{ fontSize: 11 }}>
              <span>{oauthNotice}</span>
            </div>
          )}

          <div className="tupa-form-grid">
            <label className="tupa-form-label">Grant Type</label>
            <select
              className="tupa-input"
              value={auth.grantType}
              onChange={(e) =>
                onChange({
                  ...auth,
                  grantType: e.target.value as OAuth2GrantType,
                })
              }
            >
              <option value="authorization_code">Authorization Code</option>
              <option value="client_credentials">Client Credentials</option>
              <option value="password">Password Credentials</option>
              <option value="implicit">Implicit</option>
            </select>

            {(auth.grantType === "authorization_code" || auth.grantType === "implicit") && (
              <>
                <label className="tupa-form-label">Auth URL</label>
                <input
                  type="text"
                  className="tupa-input mono"
                  value={auth.authUrl ?? ""}
                  placeholder="https://auth.example.com/oauth/authorize"
                  spellCheck={false}
                  onChange={(e) => onChange({ ...auth, authUrl: e.target.value })}
                />

                <label className="tupa-form-label">Callback URL</label>
                <input
                  type="text"
                  className="tupa-input mono"
                  value={auth.callbackUrl ?? ""}
                  placeholder="http://127.0.0.1:0/callback"
                  spellCheck={false}
                  onChange={(e) => onChange({ ...auth, callbackUrl: e.target.value })}
                />
              </>
            )}

            {auth.grantType !== "implicit" && (
              <>
                <label className="tupa-form-label">Token URL</label>
                <input
                  type="text"
                  className="tupa-input mono"
                  value={auth.tokenUrl}
                  placeholder="https://auth.example.com/oauth/token"
                  spellCheck={false}
                  onChange={(e) => onChange({ ...auth, tokenUrl: e.target.value })}
                />
              </>
            )}

            <label className="tupa-form-label">Client ID</label>
            <input
              type="text"
              className="tupa-input mono"
              value={auth.clientId}
              placeholder="{{clientId}}"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, clientId: e.target.value })}
            />

            {auth.grantType !== "implicit" && (
              <>
                <label className="tupa-form-label">Client Secret</label>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    type={revealSecret ? "text" : "password"}
                    className="tupa-input mono"
                    value={auth.clientSecret ?? ""}
                    placeholder="{{clientSecret}} (optional for PKCE)"
                    spellCheck={false}
                    onChange={(e) => onChange({ ...auth, clientSecret: e.target.value })}
                  />
                  <button
                    type="button"
                    className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                    onClick={() => setRevealSecret((v) => !v)}
                  >
                    {revealSecret ? "Hide" : "Show"}
                  </button>
                </div>

                <label className="tupa-form-label">Client Auth</label>
                <select
                  className="tupa-input"
                  value={auth.clientAuth}
                  onChange={(e) =>
                    onChange({
                      ...auth,
                      clientAuth: e.target.value === "body" ? "body" : "header",
                    })
                  }
                >
                  <option value="header">Send as Basic Auth Header</option>
                  <option value="body">Send Client Credentials in Body</option>
                </select>
              </>
            )}

            {auth.grantType === "password" && (
              <>
                <label className="tupa-form-label">Username</label>
                <input
                  type="text"
                  className="tupa-input mono"
                  value={auth.username ?? ""}
                  placeholder="{{username}}"
                  spellCheck={false}
                  onChange={(e) => onChange({ ...auth, username: e.target.value })}
                />
                <label className="tupa-form-label">Password</label>
                <input
                  type={revealSecret ? "text" : "password"}
                  className="tupa-input mono"
                  value={auth.password ?? ""}
                  placeholder="{{password}}"
                  spellCheck={false}
                  onChange={(e) => onChange({ ...auth, password: e.target.value })}
                />
              </>
            )}

            <label className="tupa-form-label">Scope</label>
            <input
              type="text"
              className="tupa-input mono"
              value={auth.scope ?? ""}
              placeholder="openid profile email"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, scope: e.target.value })}
            />

            {auth.grantType === "authorization_code" && (
              <>
                <label className="tupa-form-label">PKCE</label>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(auth.usePkce)}
                      onChange={(e) => onChange({ ...auth, usePkce: e.target.checked })}
                    />
                    Enable PKCE
                  </label>
                  {auth.usePkce && (
                    <select
                      className="tupa-input"
                      style={{ width: 110 }}
                      value={auth.pkceMethod ?? "S256"}
                      onChange={(e) =>
                        onChange({
                          ...auth,
                          pkceMethod: e.target.value === "plain" ? "plain" : "S256",
                        })
                      }
                    >
                      <option value="S256">SHA-256</option>
                      <option value="plain">Plain</option>
                    </select>
                  )}
                </div>
              </>
            )}

            <label className="tupa-form-label">Audience</label>
            <input
              type="text"
              className="tupa-input mono"
              value={auth.audience ?? ""}
              placeholder="Optional audience parameter"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, audience: e.target.value })}
            />

            <label className="tupa-form-label">Resource</label>
            <input
              type="text"
              className="tupa-input mono"
              value={auth.resource ?? ""}
              placeholder="Optional resource URI"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, resource: e.target.value })}
            />

            <label className="tupa-form-label">Token Prefix</label>
            <input
              type="text"
              className="tupa-input mono"
              value={auth.tokenPrefix ?? "Bearer"}
              placeholder="Bearer"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, tokenPrefix: e.target.value })}
            />

            <label className="tupa-form-label">Auto-Refresh</label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={auth.autoRefresh !== false}
                onChange={(e) => onChange({ ...auth, autoRefresh: e.target.checked })}
              />
              Automatically refresh expired tokens before sending requests
            </label>
          </div>
        </div>
      )}

      {auth.type === "awsSigV4" && (
        <div className="tupa-form-grid">
          <label className="tupa-form-label">Access Key</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.accessKey}
            placeholder="{{awsAccessKey}}"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, accessKey: e.target.value })}
          />

          <label className="tupa-form-label">Secret Key</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              type={revealSecret ? "text" : "password"}
              className="tupa-input mono"
              value={auth.secretKey}
              placeholder="{{awsSecretKey}}"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, secretKey: e.target.value })}
            />
            <button
              type="button"
              className="tupa-btn tupa-btn-secondary tupa-btn-sm"
              onClick={() => setRevealSecret((v) => !v)}
            >
              {revealSecret ? "Hide" : "Show"}
            </button>
          </div>

          <label className="tupa-form-label">AWS Region</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.region}
            placeholder="us-east-1"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, region: e.target.value })}
          />

          <label className="tupa-form-label">Service Name</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.service}
            placeholder="execute-api, s3, dynamodb…"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, service: e.target.value })}
          />

          <label className="tupa-form-label">Session Token</label>
          <input
            type={revealSecret ? "text" : "password"}
            className="tupa-input mono"
            value={auth.sessionToken ?? ""}
            placeholder="Optional temporary STS session token"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, sessionToken: e.target.value })}
          />

          <label className="tupa-form-label">Add Auth To</label>
          <select
            className="tupa-input"
            value={auth.addAuthTo}
            onChange={(e) =>
              onChange({
                ...auth,
                addAuthTo: e.target.value === "query" ? "query" : "header",
              })
            }
          >
            <option value="header">Request Headers</option>
            <option value="query">Query Parameters (Presigned)</option>
          </select>
        </div>
      )}

      {auth.type === "digest" && (
        <div className="tupa-form-grid">
          <label className="tupa-form-label">Username</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.username}
            placeholder="{{username}}"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, username: e.target.value })}
          />

          <label className="tupa-form-label">Password</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              type={revealSecret ? "text" : "password"}
              className="tupa-input mono"
              value={auth.password}
              placeholder="{{password}}"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, password: e.target.value })}
            />
            <button
              type="button"
              className="tupa-btn tupa-btn-secondary tupa-btn-sm"
              onClick={() => setRevealSecret((v) => !v)}
            >
              {revealSecret ? "Hide" : "Show"}
            </button>
          </div>

          <label className="tupa-form-label">Algorithm</label>
          <select
            className="tupa-input"
            value={auth.algorithm ?? "MD5"}
            onChange={(e) =>
              onChange({
                ...auth,
                algorithm: e.target.value === "SHA-256" ? "SHA-256" : "MD5",
              })
            }
          >
            <option value="MD5">MD5</option>
            <option value="SHA-256">SHA-256</option>
          </select>

          <label className="tupa-form-label">Realm</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.realm ?? ""}
            placeholder="Optional (auto-detected from WWW-Authenticate)"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, realm: e.target.value })}
          />
        </div>
      )}

      {auth.type === "ntlm" && (
        <div className="tupa-form-grid">
          <label className="tupa-form-label">Username</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.username}
            placeholder="{{username}}"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, username: e.target.value })}
          />

          <label className="tupa-form-label">Password</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              type={revealSecret ? "text" : "password"}
              className="tupa-input mono"
              value={auth.password}
              placeholder="{{password}}"
              spellCheck={false}
              onChange={(e) => onChange({ ...auth, password: e.target.value })}
            />
            <button
              type="button"
              className="tupa-btn tupa-btn-secondary tupa-btn-sm"
              onClick={() => setRevealSecret((v) => !v)}
            >
              {revealSecret ? "Hide" : "Show"}
            </button>
          </div>

          <label className="tupa-form-label">Domain</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.domain ?? ""}
            placeholder="Optional Windows domain (e.g. CORP)"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, domain: e.target.value })}
          />

          <label className="tupa-form-label">Workstation</label>
          <input
            type="text"
            className="tupa-input mono"
            value={auth.workstation ?? ""}
            placeholder="Optional workstation name"
            spellCheck={false}
            onChange={(e) => onChange({ ...auth, workstation: e.target.value })}
          />
        </div>
      )}
    </div>
  );
};
