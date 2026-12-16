import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { PanelInitState, PanelType } from "../shared/protocol";
import { rpcCall } from "./hooks/useVsCodeRpc";
import { CookiePanel } from "./panels/CookiePanel";
import { EnvironmentPanel } from "./panels/EnvironmentPanel";
import { RequestPanel } from "./panels/RequestPanel";
import { RunnerPanel } from "./panels/RunnerPanel";
import { SettingsPanel } from "./panels/SettingsPanel";
import "./styles/theme.css";
import "./styles/app.css";

interface AppBootstrapProps {
  panelType: PanelType;
  entityId?: string;
}

const App: React.FC<AppBootstrapProps> = ({ panelType, entityId }) => {
  const [initState, setInitState] = useState<PanelInitState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    rpcCall<PanelInitState>({
      type: "webview/ready",
      panelType,
      entityId,
    })
      .then((state) => {
        if (!active) return;
        if (state.settings.editorFontSize > 0) {
          document.documentElement.style.setProperty(
            "--tupa-font-code-size",
            `${state.settings.editorFontSize}px`,
          );
        }
        setInitState(state);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [panelType, entityId]);

  if (error) {
    return (
      <div className="tupa-empty-state">
        <strong style={{ color: "var(--tupa-error)" }}>Failed to initialize Tupã HTTP panel</strong>
        <div>{error}</div>
      </div>
    );
  }

  if (!initState) {
    return <div className="tupa-empty-state">Loading Tupã HTTP…</div>;
  }

  switch (initState.panelType) {
    case "request":
      return <RequestPanel initialState={initState} />;
    case "environment":
      return <EnvironmentPanel initialState={initState} />;
    case "settings":
      return <SettingsPanel initialState={initState} />;
    case "runner":
      return <RunnerPanel initialState={initState} />;
    case "cookies":
      return <CookiePanel initialState={initState} />;
  }
};

const rootEl = document.getElementById("root");
if (rootEl) {
  const rawPanel = rootEl.dataset.panelType;
  const panelType: PanelType =
    rawPanel === "environment" ||
    rawPanel === "settings" ||
    rawPanel === "runner" ||
    rawPanel === "cookies"
      ? rawPanel
      : "request";
  const entityId = rootEl.dataset.entityId || undefined;

  createRoot(rootEl).render(
    <React.StrictMode>
      <App panelType={panelType} entityId={entityId} />
    </React.StrictMode>,
  );
}
