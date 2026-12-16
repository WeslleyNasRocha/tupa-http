import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  createEnvironmentVariable,
  type Environment,
  type EnvironmentVariable,
} from "../../shared/models";
import type {
  EnvironmentPanelInitState,
  HostEventPayload,
} from "../../shared/protocol";
import { rpcCall, useHostEvent } from "../hooks/useVsCodeRpc";

interface EnvironmentPanelProps {
  initialState: EnvironmentPanelInitState;
}

export const EnvironmentPanel: React.FC<EnvironmentPanelProps> = ({ initialState }) => {
  const [env, setEnv] = useState<Environment>(initialState.environment);
  const [isActive, setIsActive] = useState(initialState.isActive);
  const [filter, setFilter] = useState("");
  const [saveState, setSaveState] = useState<"saved" | "saving">("saved");
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [linkedError, setLinkedError] = useState<string | null>(null);

  const envRef = useRef(env);
  envRef.current = env;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showEncryptOption = Boolean(initialState.workspaceStorageEnabled);

  const handleReloadLinkedEnv = async (): Promise<void> => {
    setLinkedError(null);
    try {
      const updated = await rpcCall<Environment>({
        type: "env/reloadLinked",
        environmentId: env.id,
      });
      setEnv(updated);
    } catch (err) {
      setLinkedError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUnlinkEnv = async (): Promise<void> => {
    setLinkedError(null);
    try {
      const updated = await rpcCall<Environment>({
        type: "env/unlinkFile",
        environmentId: env.id,
      });
      setEnv(updated);
    } catch (err) {
      setLinkedError(err instanceof Error ? err.message : String(err));
    }
  };

  const persistNow = useCallback(async (target: Environment) => {
    setSaveState("saving");
    const saved = await rpcCall<Environment>({
      type: "env/save",
      environment: target,
    });
    setEnv(saved);
    setSaveState("saved");
  }, []);

  const scheduleAutoSave = useCallback(
    (nextEnv: Environment) => {
      setSaveState("saving");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        void persistNow(nextEnv);
      }, 450);
    },
    [persistNow],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        void persistNow(envRef.current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [persistNow]);

  const handleHostEvent = useCallback(
    (event: HostEventPayload) => {
      if (event.type === "state/environmentsChanged") {
        setIsActive(event.activeEnvironmentId === envRef.current.id);
        const latest = event.environments.find((e) => e.id === envRef.current.id);
        if (latest && saveState === "saved") {
          setEnv(latest);
        }
      } else if (event.type === "state/entityUpdated" && event.kind === "environment") {
        const updated = event.entity as Environment;
        if (updated.id === envRef.current.id) {
          setEnv(updated);
        }
      }
    },
    [saveState],
  );

  useHostEvent(handleHostEvent);

  const updateVariables = (nextVars: EnvironmentVariable[]): void => {
    const nextEnv: Environment = { ...env, variables: nextVars };
    setEnv(nextEnv);
    scheduleAutoSave(nextEnv);
  };

  const updateVarAt = (id: string, patch: Partial<EnvironmentVariable>): void => {
    updateVariables(
      env.variables.map((v) => (v.id === id ? { ...v, ...patch } : v)),
    );
  };

  const addVar = (name = "", value = ""): void => {
    const item = createEnvironmentVariable(name, value, true, false);
    updateVariables([...env.variables, item]);
  };

  const removeVar = (id: string): void => {
    updateVariables(env.variables.filter((v) => v.id !== id));
  };

  const toggleReveal = (id: string): void => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDrop = (targetIdx: number): void => {
    if (dragIdx === null || dragIdx === targetIdx) {
      setDragIdx(null);
      return;
    }
    const next = [...env.variables];
    const [moved] = next.splice(dragIdx, 1);
    if (moved) {
      next.splice(targetIdx, 0, moved);
      updateVariables(next);
    }
    setDragIdx(null);
  };

  const filteredVars = env.variables.filter((v) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (
      v.name.toLowerCase().includes(q) ||
      (!v.secret && v.value.toLowerCase().includes(q))
    );
  });

  return (
    <div className="tupa-shell">
      <div className="tupa-panel-header">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <strong style={{ fontSize: 15 }}>{env.name}</strong>
          <span className="tupa-scope-badge">
            {env.kind === "named" ? (isActive ? "Active" : "Named") : env.kind}
          </span>
          <span style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
            {saveState === "saving" ? "Saving…" : "Saved"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            type="text"
            className="tupa-input"
            style={{ width: 200 }}
            value={filter}
            placeholder="Filter variables…"
            onChange={(e) => setFilter(e.target.value)}
          />
          {env.kind === "named" && (
            <button
              type="button"
              className={`tupa-btn ${isActive ? "tupa-btn-secondary" : ""}`}
              onClick={() => {
                void rpcCall({
                  type: "env/setActive",
                  environmentId: isActive ? null : env.id,
                });
              }}
            >
              {isActive ? "Deactivate" : "Set Active"}
            </button>
          )}
          <button
            type="button"
            className="tupa-btn tupa-btn-secondary"
            onClick={() => void persistNow(envRef.current)}
          >
            Save
          </button>
        </div>
      </div>

      <div className="tupa-tab-body">
        {env.linkedEnvFilePath && (
          <div className="tupa-banner" style={{ marginBottom: 8 }}>
            <span>
              Linked <code>.env</code> file:{" "}
              <code style={{ fontFamily: "var(--tupa-font-code)" }}>{env.linkedEnvFilePath}</code>{" "}
              (auto-reloads on save)
            </span>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                onClick={() => void handleReloadLinkedEnv()}
              >
                Reload .env
              </button>
              <button
                type="button"
                className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                onClick={() => void handleUnlinkEnv()}
              >
                Unlink
              </button>
            </div>
          </div>
        )}

        {linkedError && (
          <div className="tupa-banner error" role="alert" style={{ marginBottom: 8 }}>
            <span>{linkedError}</span>
          </div>
        )}

        <table className="tupa-kv-table">
          <thead>
            <tr>
              <th style={{ width: 24 }} />
              <th style={{ width: 32 }} />
              <th style={{ width: "30%" }}>Variable Name</th>
              <th>Value</th>
              <th style={{ width: showEncryptOption ? 168 : 92 }}>Secret</th>
              <th style={{ width: 36 }} />
            </tr>
          </thead>
          <tbody>
            {filteredVars.map((v, idx) => {
              const revealed = revealedIds.has(v.id);
              const canDrag = !filter.trim();
              return (
                <tr
                  key={v.id}
                  className={`tupa-kv-row ${!v.enabled ? "disabled" : ""}`}
                  draggable={canDrag}
                  onDragStart={() => setDragIdx(idx)}
                  onDragOver={(e) => {
                    if (canDrag) e.preventDefault();
                  }}
                  onDrop={() => handleDrop(idx)}
                >
                  <td className="tupa-drag-handle" title="Drag to reorder">
                    {canDrag ? "⋮⋮" : ""}
                  </td>
                  <td style={{ textAlign: "center" }}>
                    <input
                      type="checkbox"
                      checked={v.enabled}
                      aria-label={`Enable ${v.name}`}
                      onChange={(e) => updateVarAt(v.id, { enabled: e.target.checked })}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      className="tupa-input mono"
                      value={v.name}
                      placeholder="variableName"
                      spellCheck={false}
                      onChange={(e) => updateVarAt(v.id, { name: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type={v.secret && !revealed ? "password" : "text"}
                      className="tupa-input mono"
                      value={v.value}
                      placeholder="value"
                      spellCheck={false}
                      onChange={(e) => updateVarAt(v.id, { value: e.target.value })}
                    />
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={v.secret}
                        onChange={(e) =>
                          updateVarAt(v.id, {
                            secret: e.target.checked,
                            ...(e.target.checked && initialState.encryptSecretsEnabled
                              ? { encrypted: true }
                              : !e.target.checked
                                ? { encrypted: false }
                                : {}),
                          })
                        }
                      />
                      <span style={{ fontSize: 11 }}>Secret</span>
                    </label>
                    {v.secret && showEncryptOption && (
                      <label
                        style={{ display: "inline-flex", alignItems: "center", gap: 3, marginLeft: 6 }}
                        title="Encrypt value with AES-256-GCM when saved in workspace .tupa-http/ files"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(v.encrypted)}
                          onChange={(e) => updateVarAt(v.id, { encrypted: e.target.checked })}
                        />
                        <span style={{ fontSize: 11 }}>Enc</span>
                      </label>
                    )}
                    {v.secret && (
                      <button
                        type="button"
                        className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                        title={revealed ? "Mask value" : "Reveal value"}
                        onClick={() => toggleReveal(v.id)}
                      >
                        {revealed ? "Hide" : "Eye"}
                      </button>
                    )}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <button
                      type="button"
                      className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                      title="Delete variable"
                      onClick={() => removeVar(v.id)}
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <div>
          <button
            type="button"
            className="tupa-btn tupa-btn-secondary tupa-btn-sm"
            onClick={() => addVar()}
          >
            + Add Variable
          </button>
        </div>
      </div>
    </div>
  );
};
