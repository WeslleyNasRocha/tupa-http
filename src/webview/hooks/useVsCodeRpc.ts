import { useEffect } from "react";
import type {
  AnyHostToWebviewMessage,
  HostEventPayload,
  RpcRequestEnvelope,
  WebviewToHostPayload,
} from "../../shared/protocol";

interface VsCodeWebviewApi {
  postMessage: (message: unknown) => void;
  getState: () => unknown;
  setState: (state: unknown) => void;
}

declare global {
  function acquireVsCodeApi(): VsCodeWebviewApi;
}

let cachedApi: VsCodeWebviewApi | null = null;

function getVsCodeApi(): VsCodeWebviewApi {
  if (!cachedApi) {
    if (typeof acquireVsCodeApi === "function") {
      cachedApi = acquireVsCodeApi();
    } else {
      // Fallback mock for standalone Vite preview
      cachedApi = {
        postMessage: () => undefined,
        getState: () => undefined,
        setState: () => undefined,
      };
    }
  }
  return cachedApi;
}

type PendingResolver = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

type HostEventListener = (event: HostEventPayload) => void;

const pending = new Map<string, PendingResolver>();
const listeners = new Set<HostEventListener>();
let initialized = false;
let seq = 0;

function ensureMessageListener(): void {
  if (initialized) return;
  initialized = true;

  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    const msg = event.data as AnyHostToWebviewMessage | undefined;
    if (!msg || typeof msg !== "object") return;

    if (msg.kind === "rpc-response") {
      const entry = pending.get(msg.correlationId);
      if (!entry) return;
      pending.delete(msg.correlationId);
      if (msg.ok) {
        entry.resolve(msg.data);
      } else {
        entry.reject(new Error(msg.error.message || msg.error.code));
      }
      return;
    }

    if (msg.kind === "host-event") {
      for (const listener of listeners) {
        listener(msg.payload);
      }
    }
  });
}

export function rpcCall<T = unknown>(payload: WebviewToHostPayload): Promise<T> {
  ensureMessageListener();
  const correlationId = `rpc-${++seq}-${Date.now()}`;
  const envelope: RpcRequestEnvelope = {
    kind: "rpc-request",
    correlationId,
    payload,
  };

  return new Promise<T>((resolve, reject) => {
    pending.set(correlationId, {
      resolve: (val) => resolve(val as T),
      reject,
    });
    getVsCodeApi().postMessage(envelope);
  });
}

export function useHostEvent(handler: HostEventListener): void {
  useEffect(() => {
    ensureMessageListener();
    listeners.add(handler);
    return () => {
      listeners.delete(handler);
    };
  }, [handler]);
}
