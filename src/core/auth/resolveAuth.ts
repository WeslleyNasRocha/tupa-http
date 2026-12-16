import type {
  AuthConfig,
  Collection,
  Folder,
  InheritedAuthSummary,
} from "../../shared/models";
import {
  interpolateString,
  type DynamicVarContext,
  type ScopedVariableEntry,
} from "../variables";
import { signAwsV4 } from "./awsSigV4";
import type { DigestCredentials } from "./digest";
import {
  formatOAuth2AuthorizationHeader,
  type OAuth2AuthConfig,
  type OAuth2TokenSet,
} from "./oauth2";

export interface AuthAncestor {
  kind: "collection" | "folder";
  id: string;
  name: string;
  auth: AuthConfig;
}

export interface EffectiveAuthResolution {
  auth: AuthConfig;
  summary: InheritedAuthSummary;
}

export interface DigestChallengeAuth {
  type: "digest";
  credentials: DigestCredentials;
}

export interface NtlmChallengeAuth {
  type: "ntlm";
  username: string;
  password: string;
  domain?: string;
  workstation?: string;
}

export type ChallengeAuthConfig = DigestChallengeAuth | NtlmChallengeAuth;

export interface ApplyAuthContext {
  method?: string;
  url?: string;
  headers?: ReadonlyArray<{ name: string; value: string }>;
  body?: string | Uint8Array | Buffer | null;
  oauth2Token?: Pick<OAuth2TokenSet, "accessToken" | "tokenType">;
  awsTimestamp?: Date | string;
  awsExpiresInSeconds?: number;
}

export interface AppliedAuthResult {
  headers: Array<{ name: string; value: string }>;
  queryParams: Array<{ name: string; value: string }>;
  secretValues: string[];
  challengeAuth?: ChallengeAuthConfig;
  signedUrl?: string;
}

/**
 * Interpolates all template strings (`{{var}}`) inside an `OAuth2AuthConfig`.
 */
export function interpolateOAuth2Config(
  auth: OAuth2AuthConfig,
  variables: Map<string, ScopedVariableEntry>,
  dynamicCtx: DynamicVarContext = {},
): OAuth2AuthConfig {
  const interp = (val: string): string =>
    interpolateString(val, variables, dynamicCtx).value;

  return {
    ...auth,
    ...(auth.authUrl !== undefined ? { authUrl: interp(auth.authUrl) } : {}),
    tokenUrl: interp(auth.tokenUrl),
    ...(auth.callbackUrl !== undefined ? { callbackUrl: interp(auth.callbackUrl) } : {}),
    clientId: interp(auth.clientId),
    ...(auth.clientSecret !== undefined ? { clientSecret: interp(auth.clientSecret) } : {}),
    ...(auth.scope !== undefined ? { scope: interp(auth.scope) } : {}),
    ...(auth.state !== undefined ? { state: interp(auth.state) } : {}),
    ...(auth.audience !== undefined ? { audience: interp(auth.audience) } : {}),
    ...(auth.resource !== undefined ? { resource: interp(auth.resource) } : {}),
    ...(auth.origin !== undefined ? { origin: interp(auth.origin) } : {}),
    ...(auth.username !== undefined ? { username: interp(auth.username) } : {}),
    ...(auth.password !== undefined ? { password: interp(auth.password) } : {}),
    ...(auth.tokenPrefix !== undefined ? { tokenPrefix: interp(auth.tokenPrefix) } : {}),
    ...(auth.customParams
      ? {
          customParams: auth.customParams.map((item) => ({
            ...item,
            name: interp(item.name),
            value: interp(item.value),
          })),
        }
      : {}),
  };
}

export function buildAuthAncestors(
  collection: Collection | null | undefined,
  foldersOuterToInner: Folder[],
): AuthAncestor[] {
  const ancestors: AuthAncestor[] = [];
  if (collection) {
    ancestors.push({
      kind: "collection",
      id: collection.id,
      name: collection.name,
      auth: collection.settings.auth,
    });
  }
  for (const folder of foldersOuterToInner) {
    ancestors.push({
      kind: "folder",
      id: folder.id,
      name: folder.name,
      auth: folder.settings.auth,
    });
  }
  return ancestors;
}

/**
 * Resolves the inherited auth scheme from ancestors (outer-to-inner array;
 * walks inner-to-outer so nearest ancestor non-inherit auth wins).
 */
export function resolveInheritedAuth(
  ancestorsOuterToInner: AuthAncestor[],
): EffectiveAuthResolution {
  for (let i = ancestorsOuterToInner.length - 1; i >= 0; i--) {
    const ancestor = ancestorsOuterToInner[i];
    if (!ancestor) continue;
    if (ancestor.auth.type !== "inherit") {
      return {
        auth: ancestor.auth,
        summary: {
          authType: ancestor.auth.type,
          sourceLabel: `${ancestor.kind === "collection" ? "Collection" : "Folder"} "${ancestor.name}"`,
          sourceKind: ancestor.kind,
          sourceId: ancestor.id,
        },
      };
    }
  }
  return {
    auth: { type: "none" },
    summary: {
      authType: "none",
      sourceLabel: "No parent auth configured",
    },
  };
}

/**
 * Resolves the concrete AuthConfig for a request given its own auth and ancestors.
 */
export function resolveEffectiveAuth(
  ownAuth: AuthConfig,
  ancestorsOuterToInner: AuthAncestor[],
): EffectiveAuthResolution {
  if (ownAuth.type !== "inherit") {
    return {
      auth: ownAuth,
      summary: {
        authType: ownAuth.type,
        sourceLabel: "Request",
      },
    };
  }
  return resolveInheritedAuth(ancestorsOuterToInner);
}

/**
 * Generates outgoing headers, query params, and/or challenge-auth metadata for all supported
 * auth schemes (`none`, `basic`, `bearer`, `apiKey`, `oauth2`, `awsSigV4`, `digest`, `ntlm`),
 * interpolating `{{variables}}` in all fields.
 */
export function applyAuth(
  auth: AuthConfig,
  variables: Map<string, ScopedVariableEntry>,
  dynamicCtx: DynamicVarContext = {},
  context?: ApplyAuthContext,
): AppliedAuthResult {
  const headers: Array<{ name: string; value: string }> = [];
  const queryParams: Array<{ name: string; value: string }> = [];
  const secretValues: string[] = [];
  let challengeAuth: ChallengeAuthConfig | undefined;
  let signedUrl: string | undefined;

  const interp = (val: string): string =>
    interpolateString(val, variables, dynamicCtx).value;

  switch (auth.type) {
    case "inherit":
    case "none":
      break;

    case "basic": {
      const username = interp(auth.username);
      const password = interp(auth.password);
      // Empty password is valid and encodes "username:"
      const encoded = Buffer.from(`${username}:${password}`, "utf8").toString("base64");
      headers.push({ name: "Authorization", value: `Basic ${encoded}` });
      if (encoded.length > 0) {
        secretValues.push(encoded);
      }
      if (password.length > 0) {
        secretValues.push(password);
      }
      break;
    }

    case "bearer": {
      const token = interp(auth.token).trim();
      const rawPrefix = auth.prefix === undefined ? "Bearer" : interp(auth.prefix);
      const prefix = rawPrefix.trim();
      const headerVal = prefix.length > 0 ? `${prefix} ${token}` : token;
      if (headerVal.length > 0) {
        headers.push({ name: "Authorization", value: headerVal });
      }
      if (token.length > 0) {
        secretValues.push(token);
      }
      break;
    }

    case "apiKey": {
      const key = interp(auth.key).trim();
      const value = interp(auth.value);
      if (key.length > 0) {
        if (auth.addTo === "query") {
          queryParams.push({ name: key, value });
        } else {
          headers.push({ name: key, value });
        }
      }
      if (value.length > 0) {
        secretValues.push(value);
      }
      break;
    }

    case "oauth2": {
      if (context?.oauth2Token) {
        const tokenPrefix =
          auth.tokenPrefix !== undefined ? interp(auth.tokenPrefix) : undefined;
        const headerVal = formatOAuth2AuthorizationHeader(
          context.oauth2Token,
          tokenPrefix,
        );
        if (headerVal.length > 0) {
          headers.push({ name: "Authorization", value: headerVal });
        }
        if (context.oauth2Token.accessToken.length > 0) {
          secretValues.push(context.oauth2Token.accessToken);
        }
      }
      break;
    }

    case "awsSigV4": {
      const accessKey = interp(auth.accessKey).trim();
      const secretKey = interp(auth.secretKey);
      const sessionToken =
        auth.sessionToken !== undefined ? interp(auth.sessionToken).trim() : undefined;
      const region = interp(auth.region).trim();
      const service = interp(auth.service).trim();

      if (secretKey.length > 0) {
        secretValues.push(secretKey);
      }
      if (sessionToken && sessionToken.length > 0) {
        secretValues.push(sessionToken);
      }

      if (context?.url) {
        const signed = signAwsV4({
          method: context.method ?? "GET",
          url: context.url,
          headers: context.headers,
          body: context.body,
          accessKey,
          secretKey,
          ...(sessionToken ? { sessionToken } : {}),
          ...(region ? { region } : {}),
          ...(service ? { service } : {}),
          addAuthTo: auth.addAuthTo,
          ...(context.awsTimestamp !== undefined
            ? { timestamp: context.awsTimestamp }
            : {}),
          ...(context.awsExpiresInSeconds !== undefined
            ? { expiresInSeconds: context.awsExpiresInSeconds }
            : {}),
        });

        for (const [name, value] of Object.entries(signed.headers)) {
          headers.push({ name, value });
        }
        for (const [name, value] of Object.entries(signed.queryParams)) {
          queryParams.push({ name, value });
        }
        signedUrl = signed.signedUrl;
      }
      break;
    }

    case "digest": {
      const username = interp(auth.username);
      const password = interp(auth.password);
      const realm = auth.realm !== undefined ? interp(auth.realm) : undefined;
      if (password.length > 0) {
        secretValues.push(password);
      }
      challengeAuth = {
        type: "digest",
        credentials: {
          username,
          password,
          ...(realm ? { realm } : {}),
          ...(auth.algorithm ? { algorithm: auth.algorithm } : {}),
        },
      };
      break;
    }

    case "ntlm": {
      const username = interp(auth.username);
      const password = interp(auth.password);
      const domain = auth.domain !== undefined ? interp(auth.domain) : undefined;
      const workstation =
        auth.workstation !== undefined ? interp(auth.workstation) : undefined;
      if (password.length > 0) {
        secretValues.push(password);
      }
      challengeAuth = {
        type: "ntlm",
        username,
        password,
        ...(domain !== undefined ? { domain } : {}),
        ...(workstation !== undefined ? { workstation } : {}),
      };
      break;
    }
  }

  return {
    headers,
    queryParams,
    secretValues,
    ...(challengeAuth ? { challengeAuth } : {}),
    ...(signedUrl ? { signedUrl } : {}),
  };
}
