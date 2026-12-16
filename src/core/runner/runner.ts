import {
  generateId,
  type Collection,
  type CollectionRunConfig,
  type CollectionRunReport,
  type EntityId,
  type Environment,
  type ExecutionResult,
  type ExtensionSettings,
  type HttpRequest,
  type RequestRunSummary,
} from "../../shared/models";
import type { CookieJar } from "../cookies";
import {
  executeHttpRequest,
  type VariableMutationCallbacks,
} from "../http";
import type { GlobalStorageRepository } from "../storage";
import { loadRunnerDataFile, type DataRow } from "./dataFile";

export interface RunnerTargetEntry {
  collection: Collection;
  folderPath: string[];
  request: HttpRequest;
}

export interface RunCollectionOptions {
  config: CollectionRunConfig;
  repo: GlobalStorageRepository;
  settings: ExtensionSettings;
  cookieJar?: CookieJar;
  workspaceRoot?: string;
  signal?: AbortSignal;
  variableCallbacks?: VariableMutationCallbacks;
  onProgress?: (event: {
    runId: EntityId;
    completed: number;
    total: number;
    entry: RequestRunSummary;
  }) => void;
  scriptTimeoutMs?: number;
}

export function resolveRunnerTargets(
  repo: GlobalStorageRepository,
  targetKind: CollectionRunConfig["targetKind"],
  targetId?: EntityId,
): { title: string; targets: RunnerTargetEntry[] } {
  const targets: RunnerTargetEntry[] = [];

  if (targetKind === "collection" && targetId) {
    const col = repo.getCollection(targetId);
    if (!col) return { title: "Collection", targets: [] };
    for (const item of repo.getOrderedRequestsForCollection(col.id)) {
      targets.push({ collection: col, folderPath: item.folderPath, request: item.request });
    }
    return { title: col.name, targets };
  }

  if (targetKind === "folder" && targetId) {
    const folder = repo.getFolder(targetId);
    if (!folder) return { title: "Folder", targets: [] };
    const col = repo.getCollection(folder.collectionId);
    if (!col) return { title: folder.name, targets: [] };
    for (const item of repo.getOrderedRequestsForFolder(folder.id)) {
      targets.push({ collection: col, folderPath: item.folderPath, request: item.request });
    }
    return { title: `${col.name} / ${folder.name}`, targets };
  }

  // targetKind === "all"
  for (const col of repo.getCollections()) {
    for (const item of repo.getOrderedRequestsForCollection(col.id)) {
      targets.push({ collection: col, folderPath: item.folderPath, request: item.request });
    }
  }
  return { title: "All Collections", targets };
}

function sleepCancelable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function summarizeExecution(
  target: RunnerTargetEntry,
  iteration: number,
  result: ExecutionResult,
  skipped = false,
): RequestRunSummary {
  const passedAssertions = result.assertionResults.filter((a) => a.passed).length;
  const failedAssertions = result.assertionResults.filter((a) => !a.passed).length;

  let statusOutcome: RequestRunSummary["statusOutcome"] = "passed";
  if (skipped) {
    statusOutcome = "skipped";
  } else if (result.error) {
    statusOutcome = "error";
  } else if (failedAssertions > 0) {
    statusOutcome = "failed";
  }

  return {
    iteration,
    collectionId: target.collection.id,
    collectionName: target.collection.name,
    folderPath: target.folderPath,
    requestId: target.request.id,
    requestName: target.request.name,
    method: result.resolvedMethod,
    resolvedUrl: result.resolvedUrl,
    status: result.response?.status,
    durationMs: result.response?.timing.totalMs ?? 0,
    passedAssertions,
    failedAssertions,
    statusOutcome,
    executionResult: result,
  };
}

export function computeReportTotals(entries: RequestRunSummary[]): CollectionRunReport["totals"] {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let assertionsPassed = 0;
  let assertionsFailed = 0;

  for (const entry of entries) {
    assertionsPassed += entry.passedAssertions;
    assertionsFailed += entry.failedAssertions;
    if (entry.statusOutcome === "passed") passed++;
    else if (entry.statusOutcome === "skipped") skipped++;
    else failed++;
  }

  return {
    requests: entries.length,
    passed,
    failed,
    skipped,
    assertionsPassed,
    assertionsFailed,
  };
}

export async function runCollection(
  options: RunCollectionOptions,
): Promise<CollectionRunReport> {
  const { config, repo, settings, signal } = options;
  const startedAt = new Date().toISOString();
  const startTime = performance.now();

  const { title, targets: allTargets } = resolveRunnerTargets(
    repo,
    config.targetKind,
    config.targetId,
  );

  // Filter to selectedRequestIds if specified
  const selectedSet = new Set(config.selectedRequestIds);
  const targets =
    config.selectedRequestIds.length > 0
      ? allTargets.filter((t) => selectedSet.has(t.request.id))
      : allTargets;

  let dataRows: DataRow[] = [];
  if (config.dataFilePath) {
    dataRows = await loadRunnerDataFile(config.dataFilePath, options.workspaceRoot);
  }

  const iterationCount =
    dataRows.length > 0
      ? config.iterations > 1
        ? config.iterations
        : dataRows.length
      : Math.max(1, config.iterations);

  const resolveActiveEnv = (): Environment | null => {
    if (config.environmentId !== undefined) {
      return config.environmentId ? (repo.getEnvironment(config.environmentId) ?? null) : null;
    }
    return repo.getActiveEnvironment();
  };

  const activeEnvSnapshot = resolveActiveEnv();
  const totalTasks = iterationCount * targets.length;
  const entries: RequestRunSummary[] = [];
  let completed = 0;
  let stopTriggered = false;

  interface ScheduledTask {
    iteration: number;
    target: RunnerTargetEntry;
    iterationVars?: DataRow;
  }

  const tasks: ScheduledTask[] = [];
  for (let iter = 1; iter <= iterationCount; iter++) {
    const row = dataRows.length > 0 ? dataRows[(iter - 1) % dataRows.length] : undefined;
    for (const target of targets) {
      tasks.push({ iteration: iter, target, iterationVars: row });
    }
  }

  const dynamicallySkippedIds = new Set<string>();

  const executeTask = async (task: ScheduledTask): Promise<RequestRunSummary> => {
    const freshReq = repo.getRequest(task.target.request.id) ?? task.target.request;
    const ancestry = repo.getAncestryForRequest(freshReq);

    if (dynamicallySkippedIds.has(freshReq.id)) {
      const skippedResult: ExecutionResult = {
        executionId: generateId(),
        requestId: freshReq.id,
        resolvedMethod: freshReq.method,
        resolvedUrl: freshReq.url,
        sentHeaders: [],
        assertionResults: [],
        extractedVariables: [],
        logs: [
          {
            timestamp: new Date().toISOString(),
            phase: "system",
            level: "info",
            message: "Skipped by tupa.skipRequest().",
          },
        ],
        executedAt: new Date().toISOString(),
      };
      return summarizeExecution(task.target, task.iteration, skippedResult, true);
    }

    const out = await executeHttpRequest({
      request: freshReq,
      collection: ancestry.collection,
      foldersOuterToInner: ancestry.foldersOuterToInner,
      localEnv: repo.getLocalEnvironment(),
      activeEnv: resolveActiveEnv(),
      globalEnv: repo.getGlobalEnvironment(),
      iterationVars: task.iterationVars,
      settings,
      workspaceRoot: options.workspaceRoot,
      signal,
      cookieJar: options.cookieJar,
      variableCallbacks: options.variableCallbacks,
      scriptTimeoutMs: options.scriptTimeoutMs,
      onRunRequest: async (idOrName) => {
        const subReq = repo.findRequestByIdOrName(idOrName);
        if (!subReq) {
          throw new Error(`tupa.runRequest(): request "${idOrName}" not found.`);
        }
        const subAncestry = repo.getAncestryForRequest(subReq);
        const subOut = await executeHttpRequest({
          request: subReq,
          collection: subAncestry.collection,
          foldersOuterToInner: subAncestry.foldersOuterToInner,
          localEnv: repo.getLocalEnvironment(),
          activeEnv: resolveActiveEnv(),
          globalEnv: repo.getGlobalEnvironment(),
          iterationVars: task.iterationVars,
          settings,
          workspaceRoot: options.workspaceRoot,
          signal,
          cookieJar: options.cookieJar,
          variableCallbacks: options.variableCallbacks,
          scriptTimeoutMs: options.scriptTimeoutMs,
        });
        return subOut.result;
      },
    });

    if (out.skippedRequestIds) {
      for (const id of out.skippedRequestIds) {
        dynamicallySkippedIds.add(id);
      }
    }

    return summarizeExecution(task.target, task.iteration, out.result, Boolean(out.skipped));
  };

  if (config.mode === "parallel") {
    const concurrency = Math.max(1, Math.min(config.concurrency || 2, 20));
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (true) {
        if (signal?.aborted || stopTriggered) return;
        const idx = cursor++;
        const task = tasks[idx];
        if (!task) return;

        const summary = await executeTask(task);
        entries.push(summary);
        completed++;
        options.onProgress?.({
          runId: config.runId,
          completed,
          total: totalTasks,
          entry: summary,
        });

        if (
          config.stopOnFail &&
          (summary.statusOutcome === "failed" || summary.statusOutcome === "error")
        ) {
          stopTriggered = true;
          return;
        }
      }
    };

    const workerCount = Math.min(concurrency, Math.max(1, tasks.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } else {
    for (let i = 0; i < tasks.length; i++) {
      if (signal?.aborted || stopTriggered) break;
      const task = tasks[i]!;
      const summary = await executeTask(task);
      entries.push(summary);
      completed++;
      options.onProgress?.({
        runId: config.runId,
        completed,
        total: totalTasks,
        entry: summary,
      });

      if (
        config.stopOnFail &&
        (summary.statusOutcome === "failed" || summary.statusOutcome === "error")
      ) {
        stopTriggered = true;
        break;
      }

      if (config.delayMs > 0 && i < tasks.length - 1) {
        await sleepCancelable(config.delayMs, signal);
      }
    }
  }

  const finishedAt = new Date().toISOString();
  const totalDurationMs = Math.max(0, Math.round(performance.now() - startTime));

  return {
    runId: config.runId,
    title,
    environmentName: activeEnvSnapshot?.name,
    startedAt,
    finishedAt,
    totalDurationMs,
    canceled: Boolean(signal?.aborted),
    totals: computeReportTotals(entries),
    entries,
  };
}

export async function rerunSingleEntry(options: {
  config: CollectionRunConfig;
  repo: GlobalStorageRepository;
  settings: ExtensionSettings;
  requestId: EntityId;
  iteration: number;
  cookieJar?: CookieJar;
  workspaceRoot?: string;
  variableCallbacks?: VariableMutationCallbacks;
}): Promise<RequestRunSummary | null> {
  const { targets } = resolveRunnerTargets(
    options.repo,
    options.config.targetKind,
    options.config.targetId,
  );
  const target = targets.find((t) => t.request.id === options.requestId);
  if (!target) return null;

  let iterationVars: DataRow | undefined;
  if (options.config.dataFilePath) {
    const rows = await loadRunnerDataFile(options.config.dataFilePath, options.workspaceRoot);
    if (rows.length > 0) {
      iterationVars = rows[(Math.max(1, options.iteration) - 1) % rows.length];
    }
  }

  const freshReq = options.repo.getRequest(options.requestId) ?? target.request;
  const ancestry = options.repo.getAncestryForRequest(freshReq);
  const activeEnv =
    options.config.environmentId !== undefined
      ? options.config.environmentId
        ? (options.repo.getEnvironment(options.config.environmentId) ?? null)
        : null
      : options.repo.getActiveEnvironment();

  const out = await executeHttpRequest({
    request: freshReq,
    collection: ancestry.collection,
    foldersOuterToInner: ancestry.foldersOuterToInner,
    localEnv: options.repo.getLocalEnvironment(),
    activeEnv,
    globalEnv: options.repo.getGlobalEnvironment(),
    iterationVars,
    settings: options.settings,
    workspaceRoot: options.workspaceRoot,
    cookieJar: options.cookieJar,
    variableCallbacks: options.variableCallbacks,
  });

  return summarizeExecution(target, options.iteration, out.result, Boolean(out.skipped));
}
