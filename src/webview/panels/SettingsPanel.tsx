import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  createEnvironmentVariable,
  type Collection,
  type EnvironmentVariable,
  type Folder,
  type InheritedSettings,
} from "../../shared/models";
import type { HostEventPayload, SettingsPanelInitState } from "../../shared/protocol";
import { COMMON_HTTP_HEADERS } from "../../shared/constants";
import { AuthEditor } from "../components/AuthEditor";
import { ChainingEditor } from "../components/ChainingEditor";
import { DocsEditor } from "../components/DocsEditor";
import { KeyValueTable } from "../components/KeyValueTable";
import { PreRequestEditor, TestsEditor } from "../components/TestsEditor";
import { rpcCall, useHostEvent } from "../hooks/useVsCodeRpc";

interface SettingsPanelProps {
  initialState: SettingsPanelInitState;
}

type SettingsTab = "options" | "auth" | "headers" | "preRequest" | "tests" | "variables" | "docs";

export const SettingsPanel: React.FC<SettingsPanelProps> = ({ initialState }) => {
  const { kind } = initialState;
  const [entity, setEntity] = useState<Collection | Folder>(initialState.entity);
  const [activeTab, setActiveTab] = useState<SettingsTab>("options");
  const [saveState, setSaveState] = useState<"saved" | "saving">("saved");
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());

  const entityRef = useRef(entity);
  entityRef.current = entity;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persistNow = useCallback(
    async (target: Collection | Folder) => {
      setSaveState("saving");
      const saved = await rpcCall<Collection | Folder>({
        type: "settings/saveEntity",
        kind,
        entity: target,
      });
      setEntity(saved);
      setSaveState("saved");
    },
    [kind],
  );

  const scheduleAutoSave = useCallback(
    (nextEntity: Collection | Folder) => {
      setSaveState("saving");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        void persistNow(nextEntity);
      }, 450);
    },
    [persistNow],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        void persistNow(entityRef.current);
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
      if (
        event.type === "state/entityUpdated" &&
        event.kind === kind &&
        event.entity.id === entityRef.current.id
      ) {
        setEntity(event.entity as Collection | Folder);
      }
    },
    [kind],
  );
  useHostEvent(handleHostEvent);

  const updateSettings = (patch: Partial<InheritedSettings>): void => {
    const next = {
      ...entity,
      settings: {
        ...entity.settings,
        ...patch,
      },
    };
    setEntity(next);
    scheduleAutoSave(next);
  };

  const updateCollectionVars = (vars: EnvironmentVariable[]): void => {
    if (kind !== "collection") return;
    const next: Collection = { ...(entity as Collection), variables: vars };
    setEntity(next);
    scheduleAutoSave(next);
  };

  const updateDocs = (docs: string): void => {
    const next = { ...entity, docs };
    setEntity(next);
    scheduleAutoSave(next);
  };

  const namedEnvs = initialState.environments.filter((e) => e.kind === "named");
  const collectionVars = kind === "collection" ? (entity as Collection).variables : [];
  const hasPreRequest = Boolean(
    entity.settings.scripts.preRequestScript?.trim() ||
      (entity.settings.scripts.chainedRequests?.length ?? 0) > 0,
  );
  const collectionIdForAuth =
    kind === "collection" ? entity.id : (entity as Folder).collectionId;

  return (
    <div className="tupa-shell">
      <div className="tupa-panel-header">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <strong style={{ fontSize: 15 }}>{entity.name}</strong>
          <span className="tupa-scope-badge">{kind} Settings</span>
          <span style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
            {saveState === "saving" ? "Saving…" : "Saved"}
          </span>
        </div>
        <button
          type="button"
          className="tupa-btn tupa-btn-secondary"
          onClick={() => void persistNow(entityRef.current)}
        >
          Save
        </button>
      </div>

      <div className="tupa-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "options"}
          className={`tupa-tab ${activeTab === "options" ? "active" : ""}`}
          onClick={() => setActiveTab("options")}
        >
          Options
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "auth"}
          className={`tupa-tab ${activeTab === "auth" ? "active" : ""}`}
          onClick={() => setActiveTab("auth")}
        >
          Auth
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "headers"}
          className={`tupa-tab ${activeTab === "headers" ? "active" : ""}`}
          onClick={() => setActiveTab("headers")}
        >
          Headers
          {entity.settings.headers.filter((h) => h.enabled && h.name).length > 0 && (
            <span className="tupa-tab-count">
              {entity.settings.headers.filter((h) => h.enabled && h.name).length}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "preRequest"}
          className={`tupa-tab ${activeTab === "preRequest" ? "active" : ""}`}
          onClick={() => setActiveTab("preRequest")}
        >
          Pre-Request
          {hasPreRequest && <span className="tupa-tab-count">•</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tests"}
          className={`tupa-tab ${activeTab === "tests" ? "active" : ""}`}
          onClick={() => setActiveTab("tests")}
        >
          Tests
          {(entity.settings.assertions.length > 0 ||
            entity.settings.extractions.length > 0 ||
            entity.settings.scripts.postResponseScript?.trim()) && (
            <span className="tupa-tab-count">
              {entity.settings.assertions.length + entity.settings.extractions.length || "•"}
            </span>
          )}
        </button>
        {kind === "collection" && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "variables"}
            className={`tupa-tab ${activeTab === "variables" ? "active" : ""}`}
            onClick={() => setActiveTab("variables")}
          >
            Variables
            {collectionVars.filter((v) => v.enabled && v.name).length > 0 && (
              <span className="tupa-tab-count">
                {collectionVars.filter((v) => v.enabled && v.name).length}
              </span>
            )}
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "docs"}
          className={`tupa-tab ${activeTab === "docs" ? "active" : ""}`}
          onClick={() => setActiveTab("docs")}
        >
          Docs
          {entity.docs?.trim() && <span className="tupa-tab-count">•</span>}
        </button>
      </div>

      <div className="tupa-tab-body">
        {activeTab === "options" && (
          <div className="tupa-form-grid">
            <label className="tupa-form-label">Base URL</label>
            <div>
              <input
                type="text"
                className="tupa-input mono"
                value={entity.settings.baseUrl ?? ""}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
                onChange={(e) => updateSettings({ baseUrl: e.target.value })}
              />
              <div style={{ fontSize: 11, color: "var(--tupa-muted)", marginTop: 4 }}>
                Prepended automatically only to child requests with relative URLs (e.g.{" "}
                <code>/users</code>).
              </div>
            </div>

            <label className="tupa-form-label">Timeout (ms)</label>
            <input
              type="number"
              min={0}
              className="tupa-input mono"
              value={entity.settings.timeoutMs ?? ""}
              placeholder="Inherit global setting (0 = no timeout)"
              onChange={(e) => {
                const raw = e.target.value.trim();
                updateSettings({
                  timeoutMs: raw === "" ? undefined : Math.max(0, Number.parseInt(raw, 10) || 0),
                });
              }}
            />

            {kind === "collection" && (
              <>
                <label className="tupa-form-label">Default Environment</label>
                <select
                  className="tupa-input"
                  value={entity.settings.defaultEnvironmentId ?? ""}
                  onChange={(e) =>
                    updateSettings({
                      defaultEnvironmentId: e.target.value ? e.target.value : null,
                    })
                  }
                >
                  <option value="">Use Workspace Active Environment</option>
                  {namedEnvs.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
        )}

        {activeTab === "auth" && (
          <AuthEditor
            auth={entity.settings.auth}
            onChange={(auth) => updateSettings({ auth })}
            allowInherit={kind === "folder"}
            inheritedSummary={initialState.inheritedAuth}
            ownerId={entity.id}
            collectionId={collectionIdForAuth}
          />
        )}

        {activeTab === "headers" && (
          <KeyValueTable
            items={entity.settings.headers}
            onChange={(headers) => updateSettings({ headers })}
            keyPlaceholder="Header"
            valuePlaceholder="Value"
            keySuggestions={COMMON_HTTP_HEADERS}
          />
        )}

        {activeTab === "preRequest" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <ChainingEditor
              chains={entity.settings.scripts.chainedRequests ?? []}
              availableRequests={initialState.availableRequests ?? []}
              inheritedChains={initialState.inheritedChains}
              onChange={(chainedRequests) =>
                updateSettings({
                  scripts: { ...entity.settings.scripts, chainedRequests },
                })
              }
            />
            <PreRequestEditor
              scripts={entity.settings.scripts}
              showClearCookies={false}
              onChange={(scripts) => updateSettings({ scripts })}
            />
          </div>
        )}

        {activeTab === "tests" && (
          <TestsEditor
            assertions={entity.settings.assertions}
            extractions={entity.settings.extractions}
            scripts={entity.settings.scripts}
            valueColumnWidthPct={initialState.settings.testValueColumnWidth}
            onChangeAssertions={(assertions) => updateSettings({ assertions })}
            onChangeExtractions={(extractions) => updateSettings({ extractions })}
            onChangeScripts={(scripts) => updateSettings({ scripts })}
          />
        )}

        {activeTab === "variables" && kind === "collection" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, color: "var(--tupa-muted)" }}>
              Collection variables apply to all requests in this collection and override
              Environment variables.
            </div>
            <table className="tupa-kv-table">
              <thead>
                <tr>
                  <th style={{ width: 32 }} />
                  <th style={{ width: "32%" }}>Name</th>
                  <th>Value</th>
                  <th style={{ width: 92 }}>Secret</th>
                  <th style={{ width: 36 }} />
                </tr>
              </thead>
              <tbody>
                {collectionVars.map((v) => {
                  const revealed = revealedIds.has(v.id);
                  return (
                    <tr key={v.id} className={`tupa-kv-row ${!v.enabled ? "disabled" : ""}`}>
                      <td style={{ textAlign: "center" }}>
                        <input
                          type="checkbox"
                          checked={v.enabled}
                          onChange={(e) =>
                            updateCollectionVars(
                              collectionVars.map((item) =>
                                item.id === v.id ? { ...item, enabled: e.target.checked } : item,
                              ),
                            )
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          className="tupa-input mono"
                          value={v.name}
                          placeholder="variableName"
                          onChange={(e) =>
                            updateCollectionVars(
                              collectionVars.map((item) =>
                                item.id === v.id ? { ...item, name: e.target.value } : item,
                              ),
                            )
                          }
                        />
                      </td>
                      <td>
                        <input
                          type={v.secret && !revealed ? "password" : "text"}
                          className="tupa-input mono"
                          value={v.value}
                          placeholder="value"
                          onChange={(e) =>
                            updateCollectionVars(
                              collectionVars.map((item) =>
                                item.id === v.id ? { ...item, value: e.target.value } : item,
                              ),
                            )
                          }
                        />
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <input
                            type="checkbox"
                            checked={v.secret}
                            onChange={(e) =>
                              updateCollectionVars(
                                collectionVars.map((item) =>
                                  item.id === v.id ? { ...item, secret: e.target.checked } : item,
                                ),
                              )
                            }
                          />
                          <span style={{ fontSize: 11 }}>Secret</span>
                        </label>
                        {v.secret && (
                          <button
                            type="button"
                            className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                            onClick={() =>
                              setRevealedIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(v.id)) next.delete(v.id);
                                else next.add(v.id);
                                return next;
                              })
                            }
                          >
                            {revealed ? "Hide" : "Eye"}
                          </button>
                        )}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          type="button"
                          className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                          onClick={() =>
                            updateCollectionVars(collectionVars.filter((item) => item.id !== v.id))
                          }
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
                onClick={() =>
                  updateCollectionVars([...collectionVars, createEnvironmentVariable()])
                }
              >
                + Add Collection Variable
              </button>
            </div>
          </div>
        )}

        {activeTab === "docs" && (
          <DocsEditor
            value={entity.docs ?? ""}
            onChange={updateDocs}
            entityKind={kind}
            entityName={entity.name}
            onOpenLink={(url) => {
              void rpcCall({ type: "request/openNewFromUrl", url });
            }}
          />
        )}
      </div>
    </div>
  );
};
