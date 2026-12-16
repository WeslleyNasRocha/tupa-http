import {
  generateId,
  type AssertionResult,
  type ChainedRequestRule,
  type Collection,
  type Environment,
  type ExecutionResult,
  type ExtensionSettings,
  type Folder,
  type HttpRequest,
  type KeyValueItem,
  type ScriptLogEntry,
  type VariableScope,
} from "../../shared/models";
import {
  evaluateAssertions,
  evaluateExtractions,
  mergeInheritedAssertions,
  mergeInheritedExtractions,
} from "../assertions";
import {
  applyAuth,
  buildAuthAncestors,
  interpolateOAuth2Config,
  OAuth2TokenStore,
  resolveEffectiveAuth,
  type AppliedAuthResult,
  type OAuth2FetchFn,
  type OAuth2TokenSet,
} from "../auth";
import {
  executePreRequestChains,
  resolveChainSequence,
  type ChainExecutionSummary,
} from "../chaining";
import type { CookieJar } from "../cookies";
import { runSandboxedScript, type ScriptEnvBridge } from "../scripting";
import {
  buildVariableMap,
  collectSecretValues,
  interpolateString,
  redactSecrets,
  type DynamicVarContext,
  type InterpolationWarning,
} from "../variables";
import { buildRequestBody } from "./body";
import {
  hasExplicitHeader,
  mergeHeaderLayers,
  type HeaderLayer,
  type HeaderPair,
} from "./headers";
import {
  formatClientCertAuditLog,
  type ClientCertificateConfig,
} from "./mtls";
import { HttpTransportError, sendHttpRequest } from "./transport";
import {
  applyBaseUrl,
  buildUrlWithQueryParams,
  inferUrlScheme,
  substitutePathParams,
} from "./url";

const MAX_SCRIPT_RETRIES = 10;

export interface VariableMutationCallbacks {
  setVariable?: (name: string, value: string, scope: VariableScope) => Promise<void> | void;
  unsetVariable?: (name: string, scope: VariableScope) => Promise<void> | void;
}

export type ResolvedChainedTarget =
  | HttpRequest
  | {
      request: HttpRequest;
      collection?: Collection | null;
      foldersOuterToInner?: Folder[];
    };

export interface ExecuteRequestContext {
  request: HttpRequest;
  collection?: Collection | null;
  foldersOuterToInner?: Folder[];
  localEnv?: Environment | null;
  activeEnv?: Environment | null;
  globalEnv?: Environment | null;
  iterationVars?: Record<string, string | number | boolean>;
  requestVars?: Record<string, string | number | boolean>;
  settings: ExtensionSettings;
  workspaceRoot?: string;
  signal?: AbortSignal;
  executionId?: string;
  cookieJar?: CookieJar;
  variableCallbacks?: VariableMutationCallbacks;
  onRunRequest?: (requestIdOrName: string) => Promise<ExecutionResult>;
  scriptTimeoutMs?: number;
  retryAttempt?: number;
  // Milestone 3 & 4 optional transport, auth, and chaining extensions
  httpVersion?: "HTTP/1.1" | "HTTP/2";
  proxyUrl?: string;
  excludeProxyHosts?: string[];
  noProxyEnv?: string;
  proxyStrictSSL?: boolean;
  workspaceCertificates?: ClientCertificateConfig[];
  userCertificates?: ClientCertificateConfig[];
  oauth2TokenStore?: OAuth2TokenStore;
  oauth2EnvKey?: string;
  saveTokenPerEnvironment?: boolean;
  oauth2FetchFn?: OAuth2FetchFn;
  collectionChains?: ChainedRequestRule[];
  folderChains?: Array<ChainedRequestRule | ChainedRequestRule[]>;
  requestChains?: ChainedRequestRule[];
  resolveRequestById?: (
    requestId: string,
  ) => Promise<ResolvedChainedTarget | null | undefined> | ResolvedChainedTarget | null | undefined;
  chainCallStack?: readonly string[];
  chainDepth?: number;
  maxChainDepth?: number;
}

export type ExecuteRequestOptions = ExecuteRequestContext;

export interface ExecutedRequestOutput {
  result: ExecutionResult;
  rawBodyBuffer: Buffer;
  skipped?: boolean;
  skippedRequestIds?: string[];
  cookiesChanged?: boolean;
  variablesChanged?: boolean;
  chainSummary?: ChainExecutionSummary;
  propagatedVars?: Record<string, string | number | boolean>;
}

export function resolveInheritedBaseUrl(
  collection: Collection | null | undefined,
  foldersOuterToInner: Folder[],
): string {
  for (let i = foldersOuterToInner.length - 1; i >= 0; i--) {
    const candidate = foldersOuterToInner[i]?.settings.baseUrl?.trim();
    if (candidate) return candidate;
  }
  return collection?.settings.baseUrl?.trim() ?? "";
}

export function resolveEffectiveTimeoutMs(
  request: HttpRequest,
  collection: Collection | null | undefined,
  foldersOuterToInner: Folder[],
  settings: ExtensionSettings,
): number {
  if (request.options?.timeoutMs !== undefined && request.options.timeoutMs >= 0) {
    return request.options.timeoutMs;
  }
  for (let i = foldersOuterToInner.length - 1; i >= 0; i--) {
    const t = foldersOuterToInner[i]?.settings.timeoutMs;
    if (t !== undefined && t >= 0) return t;
  }
  if (collection?.settings.timeoutMs !== undefined && collection.settings.timeoutMs >= 0) {
    return collection.settings.timeoutMs;
  }
  return settings.requestTimeoutMs;
}

function collectPreScripts(
  collection: Collection | null | undefined,
  foldersOuterToInner: Folder[],
  request: HttpRequest,
): string[] {
  const list: string[] = [];
  if (collection?.settings.scripts.preRequestScript?.trim()) {
    list.push(collection.settings.scripts.preRequestScript);
  }
  for (const folder of foldersOuterToInner) {
    if (folder.settings.scripts.preRequestScript?.trim()) {
      list.push(folder.settings.scripts.preRequestScript);
    }
  }
  if (request.scripts.preRequestScript?.trim()) {
    list.push(request.scripts.preRequestScript);
  }
  return list;
}

function collectPostScripts(
  collection: Collection | null | undefined,
  foldersOuterToInner: Folder[],
  request: HttpRequest,
): string[] {
  const list: string[] = [];
  if (request.scripts.postResponseScript?.trim()) {
    list.push(request.scripts.postResponseScript);
  }
  for (let i = foldersOuterToInner.length - 1; i >= 0; i--) {
    const code = foldersOuterToInner[i]?.settings.scripts.postResponseScript?.trim();
    if (code) list.push(code);
  }
  if (collection?.settings.scripts.postResponseScript?.trim()) {
    list.push(collection.settings.scripts.postResponseScript);
  }
  return list;
}

export async function executeHttpRequest(
  ctx: ExecuteRequestContext,
): Promise<ExecutedRequestOutput> {
  const executionId = ctx.executionId ?? generateId();
  const executedAt = new Date().toISOString();
  const folders = ctx.foldersOuterToInner ?? [];
  const logs: ScriptLogEntry[] = [];
  const assertionResults: AssertionResult[] = [];
  const extractedVariables: ExecutionResult["extractedVariables"] = [];
  const skippedRequestIds: string[] = [];
  const retryAttempt = ctx.retryAttempt ?? 0;

  let cookiesChanged = false;
  let variablesChanged = false;
  let visualization: ExecutionResult["visualization"] | undefined;
  let chainSummary: ChainExecutionSummary | undefined;

  // Clone request so pre-request script mutations never corrupt the caller's saved model
  const workingRequest: HttpRequest = structuredClone(ctx.request);
  const runtimeVars: Record<string, string | number | boolean> = {
    ...(ctx.requestVars ?? {}),
  };
  const mutatedVars: Record<string, string | number | boolean> = {};

  // Keep in-memory mutable copies of env/collection vars so mutations during pre-scripts
  // are immediately visible to interpolation and post-scripts
  const pendingMutations: Array<
    | { kind: "set"; name: string; value: string; scope: VariableScope }
    | { kind: "unset"; name: string; scope: VariableScope }
  > = [];

  const dynamicCtx: DynamicVarContext = {
    requestName: workingRequest.name,
    collectionName: ctx.collection?.name ?? "",
    workspaceRoot: ctx.workspaceRoot,
  };

  const buildCurrentVarMap = () =>
    buildVariableMap({
      requestVars: runtimeVars,
      iterationVars: ctx.iterationVars,
      collectionVars: ctx.collection?.variables,
      localEnv: ctx.localEnv,
      activeEnv: ctx.activeEnv,
      globalEnv: ctx.globalEnv,
      localOverridesActive: ctx.settings.localOverridesActive,
    });

  const applyVariableMutation = async (
    name: string,
    value: string,
    scope: VariableScope,
    isSecret = false,
  ): Promise<void> => {
    const trimmed = name.trim();
    if (!trimmed) return;
    runtimeVars[trimmed] = value;
    mutatedVars[trimmed] = value;
    pendingMutations.push({ kind: "set", name: trimmed, value, scope });
    if (scope !== "request") {
      variablesChanged = true;
      await ctx.variableCallbacks?.setVariable?.(trimmed, value, scope);
    }
    extractedVariables.push({
      name: trimmed,
      scope,
      masked: isSecret,
      valuePreview: isSecret ? "••••••••" : value.slice(0, 120),
    });
  };

  const createScriptEnvBridge = (): ScriptEnvBridge => ({
    activeName: ctx.activeEnv?.name ?? "",
    get(name: string): string | undefined {
      const map = buildCurrentVarMap();
      const entry = map.get(name);
      if (!entry) return undefined;
      return interpolateString(entry.value, map, dynamicCtx).value;
    },
    set(name: string, value: unknown, scope: VariableScope = "active"): void {
      const strVal =
        value === null || value === undefined
          ? ""
          : typeof value === "string"
            ? value
            : typeof value === "number" || typeof value === "boolean"
              ? String(value)
              : JSON.stringify(value);
      runtimeVars[name] = strVal;
      mutatedVars[name] = strVal;
      pendingMutations.push({ kind: "set", name, value: strVal, scope });
      if (scope !== "request") {
        variablesChanged = true;
      }
    },
    unset(name: string, scope: VariableScope = "active"): void {
      delete runtimeVars[name];
      delete mutatedVars[name];
      pendingMutations.push({ kind: "unset", name, scope });
      if (scope !== "request") {
        variablesChanged = true;
      }
    },
    interpolate(template: string): string {
      return interpolateString(template, buildCurrentVarMap(), dynamicCtx).value;
    },
  });

  const flushScriptMutations = async (): Promise<void> => {
    while (pendingMutations.length > 0) {
      const mut = pendingMutations.shift()!;
      if (mut.scope === "request") continue;
      if (mut.kind === "set") {
        await ctx.variableCallbacks?.setVariable?.(mut.name, mut.value, mut.scope);
      } else {
        await ctx.variableCallbacks?.unsetVariable?.(mut.name, mut.scope);
      }
    }
  };

  // ---- Phase 0: Declarative Conditional Pre-Request Chaining ----
  const effectiveCollectionChains =
    ctx.collectionChains ?? ctx.collection?.settings.scripts.chainedRequests;
  const effectiveFolderChains =
    ctx.folderChains ?? folders.map((f) => f.settings.scripts.chainedRequests ?? []);
  const effectiveRequestChains =
    ctx.requestChains ?? workingRequest.scripts.chainedRequests;

  const resolvedChains = resolveChainSequence(
    effectiveCollectionChains,
    effectiveFolderChains,
    effectiveRequestChains,
  );

  if (resolvedChains.length > 0) {
    chainSummary = await executePreRequestChains(resolvedChains, {
      currentRequestId: workingRequest.id,
      callStack: ctx.chainCallStack,
      depth: ctx.chainDepth ?? 0,
      maxDepth: ctx.maxChainDepth,
      signal: ctx.signal,
      getVariable: (name: string) => {
        const map = buildCurrentVarMap();
        const entry = map.get(name);
        if (!entry) return undefined;
        return interpolateString(entry.value, map, dynamicCtx).value;
      },
      interpolate: (template: string) =>
        interpolateString(template, buildCurrentVarMap(), dynamicCtx).value,
      executeRequest: async (targetRequestId, childContext) => {
        if (ctx.resolveRequestById) {
          const resolvedTarget = await ctx.resolveRequestById(targetRequestId);
          if (!resolvedTarget) {
            throw new Error(`Chained request not found: "${targetRequestId}"`);
          }
          const isWrapper =
            typeof resolvedTarget === "object" &&
            resolvedTarget !== null &&
            "request" in resolvedTarget;
          const targetReq = isWrapper ? resolvedTarget.request : resolvedTarget;
          const targetCol = isWrapper
            ? (resolvedTarget.collection ?? ctx.collection)
            : ctx.collection;
          const targetFolders = isWrapper ? (resolvedTarget.foldersOuterToInner ?? []) : [];

          const childVarCallbacks: VariableMutationCallbacks = {
            setVariable: async (name, value, scope) => {
              runtimeVars[name] = value;
              mutatedVars[name] = value;
              variablesChanged = true;
              await ctx.variableCallbacks?.setVariable?.(name, value, scope);
            },
            unsetVariable: async (name, scope) => {
              delete runtimeVars[name];
              delete mutatedVars[name];
              variablesChanged = true;
              await ctx.variableCallbacks?.unsetVariable?.(name, scope);
            },
          };

          const childOut = await executeHttpRequest({
            ...ctx,
            request: targetReq,
            collection: targetCol,
            foldersOuterToInner: targetFolders,
            requestVars: { ...runtimeVars },
            executionId: undefined,
            retryAttempt: 0,
            collectionChains: undefined,
            folderChains: undefined,
            requestChains: undefined,
            chainCallStack: childContext.callStack,
            chainDepth: childContext.depth,
            variableCallbacks: childVarCallbacks,
          });

          if (childOut.propagatedVars) {
            for (const [k, v] of Object.entries(childOut.propagatedVars)) {
              runtimeVars[k] = v;
              mutatedVars[k] = v;
            }
          }
          if (childOut.cookiesChanged) cookiesChanged = true;
          if (childOut.variablesChanged) variablesChanged = true;
          return childOut.result;
        }

        if (ctx.onRunRequest) {
          return await ctx.onRunRequest(targetRequestId);
        }

        throw new Error(
          `Cannot execute chained request "${targetRequestId}": no resolveRequestById or onRunRequest callback provided.`,
        );
      },
    });

    logs.push(...chainSummary.logs);

    if (chainSummary.aborted) {
      return {
        result: {
          executionId,
          requestId: workingRequest.id,
          resolvedMethod: workingRequest.method,
          resolvedUrl: workingRequest.url,
          sentHeaders: [],
          error: {
            code: chainSummary.abortCode ?? "ERR_CHAIN_FAILED",
            message: chainSummary.abortReason ?? "Pre-request chain failed.",
            phase: "preScript",
            ...(chainSummary.abortCode === "ABORT_ERR" ? { canceled: true } : {}),
          },
          assertionResults,
          extractedVariables,
          logs,
          executedAt,
        },
        rawBodyBuffer: Buffer.alloc(0),
        skippedRequestIds,
        cookiesChanged,
        variablesChanged,
        chainSummary,
        propagatedVars: mutatedVars,
      };
    }
  }

  // ---- Phase 1: Pre-Request Scripts (Collection -> Folder -> Request) ----
  const preScripts = collectPreScripts(ctx.collection, folders, workingRequest);
  for (const scriptCode of preScripts) {
    const out = await runSandboxedScript({
      code: scriptCode,
      phase: "pre",
      request: workingRequest,
      env: createScriptEnvBridge(),
      cookieJar: ctx.cookieJar,
      workspaceRoot: ctx.workspaceRoot,
      timeoutMs: ctx.scriptTimeoutMs,
      onRunRequest: ctx.onRunRequest,
    });
    logs.push(...out.logs);
    assertionResults.push(...out.tests);
    skippedRequestIds.push(...out.skippedRequestIds);
    await flushScriptMutations();

    if (out.error) {
      return {
        result: {
          executionId,
          requestId: workingRequest.id,
          resolvedMethod: workingRequest.method,
          resolvedUrl: workingRequest.url,
          sentHeaders: [],
          error: {
            code: out.error.timedOut ? "ERR_SCRIPT_TIMEOUT" : "ERR_PRE_SCRIPT",
            message: `Pre-request script error: ${out.error.message}`,
            phase: "preScript",
          },
          assertionResults,
          extractedVariables,
          logs,
          executedAt,
        },
        rawBodyBuffer: Buffer.alloc(0),
        skippedRequestIds,
        cookiesChanged,
        variablesChanged,
        ...(chainSummary ? { chainSummary } : {}),
        propagatedVars: mutatedVars,
      };
    }

    if (out.skipRequested) {
      logs.push({
        timestamp: new Date().toISOString(),
        phase: "system",
        level: "info",
        message: "Request skipped by pre-request script (tupa.skipRequest()).",
      });
      return {
        result: {
          executionId,
          requestId: workingRequest.id,
          resolvedMethod: workingRequest.method,
          resolvedUrl: workingRequest.url,
          sentHeaders: [],
          assertionResults,
          extractedVariables,
          logs,
          executedAt,
        },
        rawBodyBuffer: Buffer.alloc(0),
        skipped: true,
        skippedRequestIds,
        cookiesChanged,
        variablesChanged,
        ...(chainSummary ? { chainSummary } : {}),
        propagatedVars: mutatedVars,
      };
    }
  }

  // ---- Phase 2: Interpolate & Prepare Request ----
  const variables = buildCurrentVarMap();
  const warnings: InterpolationWarning[] = [];
  const interp = (template: string): string => {
    const res = interpolateString(template, variables, dynamicCtx);
    warnings.push(...res.warnings);
    return res.value;
  };

  const secretValues = collectSecretValues(variables, dynamicCtx);
  const effectiveHttpVersion = ctx.httpVersion ?? ctx.settings.httpVersion;
  const timeoutMs = resolveEffectiveTimeoutMs(
    workingRequest,
    ctx.collection,
    folders,
    ctx.settings,
  );

  const authAncestors = buildAuthAncestors(ctx.collection, folders);
  const effectiveAuthRes = resolveEffectiveAuth(workingRequest.auth, authAncestors);
  const effectiveAuth = effectiveAuthRes.auth;

  // Resolve OAuth 2.0 token (auto-fetch / auto-refresh) before applying auth headers
  let oauth2Token: OAuth2TokenSet | undefined;
  const extraAuthSecrets: string[] = [];

  if (effectiveAuth.type === "oauth2") {
    const interpolatedOAuth2 = interpolateOAuth2Config(effectiveAuth, variables, dynamicCtx);
    if (interpolatedOAuth2.clientSecret) {
      extraAuthSecrets.push(interpolatedOAuth2.clientSecret);
    }
    if (interpolatedOAuth2.password) {
      extraAuthSecrets.push(interpolatedOAuth2.password);
    }

    const tokenStore = ctx.oauth2TokenStore ?? new OAuth2TokenStore();
    const ownerId = effectiveAuthRes.summary.sourceId ?? workingRequest.id;
    const environmentId = ctx.oauth2EnvKey ?? ctx.activeEnv?.id ?? null;
    const saveTokenPerEnvironment =
      ctx.saveTokenPerEnvironment ?? Boolean(ctx.oauth2EnvKey);

    const oauth2Fetch: OAuth2FetchFn =
      ctx.oauth2FetchFn ??
      (async (inputUrl, init) => {
        const reqHeaders: HeaderPair[] = init?.headers
          ? Object.entries(init.headers).map(([name, value]) => ({ name, value }))
          : [];
        const bodyBuf = init?.body !== undefined ? Buffer.from(init.body, "utf8") : null;
        const transportRes = await sendHttpRequest({
          method: (init?.method ?? "POST") as HttpRequest["method"],
          url: inputUrl,
          headers: reqHeaders,
          body: bodyBuf,
          followRedirects: true,
          timeoutMs,
          rejectUnauthorized: ctx.settings.rejectUnauthorized,
          responseDisplayLimitMb: ctx.settings.responseDisplayLimitMb,
          signal: init?.signal ?? ctx.signal,
          httpVersion: effectiveHttpVersion,
          proxyUrl: ctx.proxyUrl,
          excludeProxyHosts: ctx.excludeProxyHosts,
          noProxyEnv: ctx.noProxyEnv,
          proxyStrictSSL: ctx.proxyStrictSSL,
          workspaceCertificates: ctx.workspaceCertificates,
          userCertificates: ctx.userCertificates,
          workspaceRoot: ctx.workspaceRoot,
        });
        const text = transportRes.rawBodyBuffer.toString("utf8");
        return {
          ok: transportRes.response.status >= 200 && transportRes.response.status < 300,
          status: transportRes.response.status,
          statusText: transportRes.response.statusText,
          text: async () => text,
          headers: {
            get: (name: string) =>
              transportRes.response.headers.find(
                (h) => h.name.toLowerCase() === name.toLowerCase(),
              )?.value ?? null,
          },
        };
      });

    try {
      oauth2Token = await tokenStore.getValidToken(
        { ownerId, environmentId, saveTokenPerEnvironment },
        interpolatedOAuth2,
        {
          fetchFn: oauth2Fetch,
          signal: ctx.signal,
          logger: (entry) => {
            logs.push({
              timestamp: new Date().toISOString(),
              phase: "pre",
              level: entry.level,
              message: redactSecrets(entry.message, [...secretValues, ...extraAuthSecrets]),
            });
          },
        },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const secretsForErr = [...secretValues, ...extraAuthSecrets].sort(
        (a, b) => b.length - a.length,
      );
      return {
        result: {
          executionId,
          requestId: workingRequest.id,
          resolvedMethod: workingRequest.method,
          resolvedUrl: redactSecrets(workingRequest.url, secretsForErr),
          sentHeaders: [],
          error: {
            code: "ERR_OAUTH2",
            message: redactSecrets(message, secretsForErr),
            phase: "auth",
          },
          assertionResults,
          extractedVariables,
          logs,
          executedAt,
        },
        rawBodyBuffer: Buffer.alloc(0),
        skippedRequestIds,
        cookiesChanged,
        variablesChanged,
        ...(chainSummary ? { chainSummary } : {}),
        propagatedVars: mutatedVars,
      };
    }

    if (!oauth2Token) {
      const secretsForErr = [...secretValues, ...extraAuthSecrets].sort(
        (a, b) => b.length - a.length,
      );
      return {
        result: {
          executionId,
          requestId: workingRequest.id,
          resolvedMethod: workingRequest.method,
          resolvedUrl: redactSecrets(workingRequest.url, secretsForErr),
          sentHeaders: [],
          error: {
            code: "ERR_OAUTH2_NO_TOKEN",
            message:
              "No cached OAuth 2.0 access token is available for this request. Obtain a token first.",
            phase: "auth",
          },
          assertionResults,
          extractedVariables,
          logs,
          executedAt,
        },
        rawBodyBuffer: Buffer.alloc(0),
        skippedRequestIds,
        cookiesChanged,
        variablesChanged,
        ...(chainSummary ? { chainSummary } : {}),
        propagatedVars: mutatedVars,
      };
    }
  }

  // First auth pass (handles basic, bearer, apiKey, oauth2, digest, ntlm; awsSigV4 runs after URL/body/headers are ready)
  let appliedAuth: AppliedAuthResult =
    effectiveAuth.type === "awsSigV4"
      ? { headers: [], queryParams: [], secretValues: [] }
      : applyAuth(
          effectiveAuth,
          variables,
          dynamicCtx,
          oauth2Token ? { oauth2Token } : undefined,
        );

  let allSecrets = [...secretValues, ...extraAuthSecrets, ...appliedAuth.secretValues].sort(
    (a, b) => b.length - a.length,
  );

  const inheritedBaseUrl = interp(resolveInheritedBaseUrl(ctx.collection, folders));
  const rawUrlInterpolated = interp(workingRequest.url);

  const interpolatedPathParams: KeyValueItem[] = workingRequest.pathParams.map((p) => ({
    ...p,
    value: interp(p.value),
  }));

  const interpolatedQueryParams: KeyValueItem[] = workingRequest.queryParams.map((q) => ({
    ...q,
    name: interp(q.name),
    value: interp(q.value),
  }));

  for (const authQuery of appliedAuth.queryParams) {
    interpolatedQueryParams.push({
      id: generateId(),
      name: authQuery.name,
      value: authQuery.value,
      enabled: true,
    });
  }

  let resolvedUrl = applyBaseUrl(rawUrlInterpolated, inheritedBaseUrl);
  if (workingRequest.queryParams.length > 0 || appliedAuth.queryParams.length > 0) {
    resolvedUrl = buildUrlWithQueryParams(resolvedUrl, interpolatedQueryParams, {
      encodeForWire: true,
    });
  }
  resolvedUrl = substitutePathParams(resolvedUrl, interpolatedPathParams);
  resolvedUrl = inferUrlScheme(resolvedUrl);

  // Per-request clear cookies before send
  if (ctx.cookieJar && workingRequest.scripts.clearCookiesBeforeSend) {
    if (ctx.cookieJar.clearCookiesForUrl(resolvedUrl)) {
      cookiesChanged = true;
    }
  }

  let builtBody: Awaited<ReturnType<typeof buildRequestBody>>;
  try {
    builtBody = await buildRequestBody(workingRequest.body, {
      workspaceRoot: ctx.workspaceRoot,
      interpolate: interp,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      result: {
        executionId,
        requestId: workingRequest.id,
        resolvedMethod: workingRequest.method,
        resolvedUrl: redactSecrets(resolvedUrl, allSecrets),
        sentHeaders: [],
        error: {
          code: "ERR_BODY_BUILD",
          message,
          phase: "interpolate",
        },
        assertionResults,
        extractedVariables,
        logs,
        executedAt,
      },
      rawBodyBuffer: Buffer.alloc(0),
      skippedRequestIds,
      cookiesChanged,
      variablesChanged,
      ...(chainSummary ? { chainSummary } : {}),
      propagatedVars: mutatedVars,
    };
  }

  // Merge Headers
  const layers: HeaderLayer[] = [];

  if (ctx.settings.defaultHeaders.length > 0) {
    layers.push({
      source: "Default",
      headers: ctx.settings.defaultHeaders.map((h) => ({
        name: interp(h.name),
        value: interp(h.value),
      })),
    });
  }

  if (ctx.collection && ctx.collection.settings.headers.length > 0) {
    layers.push({
      source: `Collection "${ctx.collection.name}"`,
      headers: ctx.collection.settings.headers
        .filter((h) => h.enabled)
        .map((h) => ({ name: interp(h.name), value: interp(h.value) })),
    });
  }

  for (const folder of folders) {
    if (folder.settings.headers.length > 0) {
      layers.push({
        source: `Folder "${folder.name}"`,
        headers: folder.settings.headers
          .filter((h) => h.enabled)
          .map((h) => ({ name: interp(h.name), value: interp(h.value) })),
      });
    }
  }

  if (workingRequest.headers.length > 0) {
    layers.push({
      source: "Request",
      headers: workingRequest.headers
        .filter((h) => h.enabled)
        .map((h) => ({ name: interp(h.name), value: interp(h.value) })),
    });
  }

  const preAutoHeaders = mergeHeaderLayers(layers);

  if (
    ctx.settings.autoContentType &&
    builtBody.autoContentType &&
    !hasExplicitHeader(preAutoHeaders, "Content-Type")
  ) {
    layers.push({
      source: "Auto Content-Type",
      headers: [{ name: "Content-Type", value: builtBody.autoContentType }],
    });
  }

  if (appliedAuth.headers.length > 0) {
    layers.push({
      source: "Auth",
      headers: appliedAuth.headers,
    });
  }

  let finalHeaders = mergeHeaderLayers(layers);

  // Attach RFC 6265 Cookie Jar header merged with any explicit Cookie header
  const useCookieJar = workingRequest.options?.useCookieJar !== false;
  if (ctx.cookieJar && useCookieJar) {
    const manualCookieIdx = finalHeaders.findIndex(
      (h) => h.name.toLowerCase() === "cookie",
    );
    const manualCookieVal =
      manualCookieIdx !== -1 ? finalHeaders[manualCookieIdx]?.value : undefined;
    const mergedCookie = ctx.cookieJar.buildCookieHeader(resolvedUrl, manualCookieVal);
    if (mergedCookie) {
      if (manualCookieIdx !== -1) {
        finalHeaders[manualCookieIdx] = { name: "Cookie", value: mergedCookie };
      } else {
        finalHeaders.push({ name: "Cookie", value: mergedCookie });
      }
    }
  }

  // Second auth pass for AWS SigV4 (signs finalized method, URL, headers, and body)
  if (effectiveAuth.type === "awsSigV4") {
    try {
      appliedAuth = applyAuth(effectiveAuth, variables, dynamicCtx, {
        method: workingRequest.method,
        url: resolvedUrl,
        headers: finalHeaders,
        body: builtBody.buffer,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        result: {
          executionId,
          requestId: workingRequest.id,
          resolvedMethod: workingRequest.method,
          resolvedUrl: redactSecrets(resolvedUrl, allSecrets),
          sentHeaders: finalHeaders.map((h) => ({
            name: h.name,
            value: redactSecrets(h.value, allSecrets),
          })),
          error: {
            code: "ERR_AWS_SIGV4",
            message: redactSecrets(message, allSecrets),
            phase: "auth",
          },
          assertionResults,
          extractedVariables,
          logs,
          executedAt,
        },
        rawBodyBuffer: Buffer.alloc(0),
        skippedRequestIds,
        cookiesChanged,
        variablesChanged,
        ...(chainSummary ? { chainSummary } : {}),
        propagatedVars: mutatedVars,
      };
    }

    if (appliedAuth.secretValues.length > 0) {
      allSecrets = [...allSecrets, ...appliedAuth.secretValues].sort(
        (a, b) => b.length - a.length,
      );
    }

    if (effectiveAuth.addAuthTo === "query" && appliedAuth.signedUrl) {
      resolvedUrl = appliedAuth.signedUrl;
    }

    if (appliedAuth.headers.length > 0) {
      finalHeaders = mergeHeaderLayers([
        { source: "Prepared", headers: finalHeaders },
        { source: "Auth", headers: appliedAuth.headers },
      ]);
    }
  }

  let redactedSentHeaders = finalHeaders.map((h) => ({
    name: h.name,
    value: redactSecrets(h.value, allSecrets),
  }));

  for (const w of warnings) {
    logs.push({
      timestamp: new Date().toISOString(),
      phase: "system",
      level: "warn",
      message: w.message,
    });
  }

  // ---- Phase 3: HTTP Transport ----
  const followRedirects =
    workingRequest.options?.followRedirects ?? ctx.settings.followRedirects;

  let transportOut: Awaited<ReturnType<typeof sendHttpRequest>>;
  try {
    transportOut = await sendHttpRequest({
      method: workingRequest.method,
      url: resolvedUrl,
      headers: finalHeaders,
      body: builtBody.buffer,
      followRedirects,
      timeoutMs,
      rejectUnauthorized: ctx.settings.rejectUnauthorized,
      responseDisplayLimitMb: ctx.settings.responseDisplayLimitMb,
      signal: ctx.signal,
      httpVersion: effectiveHttpVersion,
      proxyUrl: ctx.proxyUrl,
      excludeProxyHosts: ctx.excludeProxyHosts,
      noProxyEnv: ctx.noProxyEnv,
      proxyStrictSSL: ctx.proxyStrictSSL,
      workspaceCertificates: ctx.workspaceCertificates,
      userCertificates: ctx.userCertificates,
      workspaceRoot: ctx.workspaceRoot,
      challengeAuth: appliedAuth.challengeAuth,
    });
  } catch (err) {
    const transportErr =
      err instanceof HttpTransportError
        ? err
        : new HttpTransportError(
            err instanceof Error ? err.message : String(err),
            "NETWORK_ERROR",
          );

    return {
      result: {
        executionId,
        requestId: workingRequest.id,
        resolvedMethod: workingRequest.method,
        resolvedUrl: redactSecrets(resolvedUrl, allSecrets),
        sentHeaders: redactedSentHeaders,
        error: {
          code: transportErr.code,
          message: redactSecrets(transportErr.message, allSecrets),
          phase: "network",
          canceled: transportErr.canceled,
        },
        assertionResults,
        extractedVariables,
        logs,
        executedAt,
      },
      rawBodyBuffer: Buffer.alloc(0),
      skippedRequestIds,
      cookiesChanged,
      variablesChanged,
      ...(chainSummary ? { chainSummary } : {}),
      propagatedVars: mutatedVars,
    };
  }

  // Record mTLS audit logs (passphrases are never included)
  if (transportOut.auditLogs) {
    for (const entry of transportOut.auditLogs) {
      logs.push({
        timestamp: entry.timestamp,
        phase: "system",
        level: entry.level,
        message: redactSecrets(formatClientCertAuditLog(entry), allSecrets),
      });
    }
  }

  // Reflect final headers sent after any Digest/NTLM challenge handshake
  if (transportOut.finalSentHeaders) {
    redactedSentHeaders = transportOut.finalSentHeaders.map((h) => ({
      name: h.name,
      value: redactSecrets(h.value, allSecrets),
    }));
  }

  // Capture Set-Cookie headers into Cookie Jar
  if (ctx.cookieJar && useCookieJar) {
    const setCookieValues = transportOut.response.headers
      .filter((h) => h.name.toLowerCase() === "set-cookie")
      .map((h) => h.value);
    if (ctx.cookieJar.storeSetCookies(transportOut.finalUrl, setCookieValues)) {
      cookiesChanged = true;
    }
  }

  // Always evaluate assertions & extractions against the FULL uncompressed body
  const fullBodyText = transportOut.rawBodyBuffer.toString("utf8");

  // ---- Phase 4: Declarative Assertions & Variable Extractions ----
  const effectiveAssertions = mergeInheritedAssertions(
    ctx.collection,
    folders,
    workingRequest,
  );
  const evalAssertions = evaluateAssertions(
    effectiveAssertions,
    transportOut.response,
    fullBodyText,
    (tpl) => interpolateString(tpl, buildCurrentVarMap(), dynamicCtx).value,
    ctx.workspaceRoot,
  );
  assertionResults.push(...evalAssertions);

  const effectiveExtractions = mergeInheritedExtractions(
    ctx.collection,
    folders,
    workingRequest,
  );
  const evaluatedExtractions = evaluateExtractions(
    effectiveExtractions,
    transportOut.response,
    fullBodyText,
    (tpl) => interpolateString(tpl, buildCurrentVarMap(), dynamicCtx).value,
  );
  for (const ext of evaluatedExtractions) {
    if (ext.shouldSet) {
      await applyVariableMutation(ext.name, ext.value, ext.scope);
    }
  }

  // ---- Phase 5: Post-Response Scripts (Request -> Folder -> Collection) ----
  let retryOutput: ExecutedRequestOutput | undefined;
  const postScripts = collectPostScripts(ctx.collection, folders, workingRequest);

  for (const scriptCode of postScripts) {
    const out = await runSandboxedScript({
      code: scriptCode,
      phase: "post",
      request: workingRequest,
      response: transportOut.response,
      rawBodyBuffer: transportOut.rawBodyBuffer,
      env: createScriptEnvBridge(),
      cookieJar: ctx.cookieJar,
      workspaceRoot: ctx.workspaceRoot,
      timeoutMs: ctx.scriptTimeoutMs,
      onRunRequest: ctx.onRunRequest,
      onRetryRequest: async () => {
        if (retryAttempt >= MAX_SCRIPT_RETRIES) {
          throw new Error(`Maximum script retry limit (${MAX_SCRIPT_RETRIES}) exceeded.`);
        }
        await flushScriptMutations();
        retryOutput = await executeHttpRequest({
          ...ctx,
          requestVars: { ...runtimeVars },
          retryAttempt: retryAttempt + 1,
        });
        return retryOutput.result;
      },
    });

    logs.push(...out.logs);
    assertionResults.push(...out.tests);
    skippedRequestIds.push(...out.skippedRequestIds);
    if (out.visualization) {
      visualization = out.visualization;
    }
    await flushScriptMutations();

    if (out.error) {
      return {
        result: {
          executionId,
          requestId: workingRequest.id,
          resolvedMethod: workingRequest.method,
          resolvedUrl: redactSecrets(transportOut.finalUrl, allSecrets),
          sentHeaders: redactedSentHeaders,
          response: transportOut.response,
          error: {
            code: out.error.timedOut ? "ERR_SCRIPT_TIMEOUT" : "ERR_POST_SCRIPT",
            message: `Post-response script error: ${out.error.message}`,
            phase: "postScript",
          },
          assertionResults,
          extractedVariables,
          logs,
          ...(visualization ? { visualization } : {}),
          executedAt,
        },
        rawBodyBuffer: transportOut.rawBodyBuffer,
        skippedRequestIds,
        cookiesChanged,
        variablesChanged,
        ...(chainSummary ? { chainSummary } : {}),
        propagatedVars: mutatedVars,
      };
    }

    if (retryOutput) {
      return {
        ...retryOutput,
        cookiesChanged: cookiesChanged || retryOutput.cookiesChanged,
        variablesChanged: variablesChanged || retryOutput.variablesChanged,
        ...(chainSummary && !retryOutput.chainSummary ? { chainSummary } : {}),
        propagatedVars: { ...mutatedVars, ...(retryOutput.propagatedVars ?? {}) },
        result: {
          ...retryOutput.result,
          logs: [...logs, ...retryOutput.result.logs],
          ...(visualization && !retryOutput.result.visualization
            ? { visualization }
            : {}),
        },
      };
    }
  }

  return {
    result: {
      executionId,
      requestId: workingRequest.id,
      resolvedMethod: workingRequest.method,
      resolvedUrl: redactSecrets(transportOut.finalUrl, allSecrets),
      sentHeaders: redactedSentHeaders,
      response: transportOut.response,
      assertionResults,
      extractedVariables,
      logs,
      ...(visualization ? { visualization } : {}),
      executedAt,
    },
    rawBodyBuffer: transportOut.rawBodyBuffer,
    skippedRequestIds,
    cookiesChanged,
    variablesChanged,
    ...(chainSummary ? { chainSummary } : {}),
    propagatedVars: mutatedVars,
  };
}
