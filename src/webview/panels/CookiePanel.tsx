import React, { useCallback, useMemo, useState } from "react";
import type { StoredCookie } from "../../shared/models";
import type { CookiePanelInitState, HostEventPayload } from "../../shared/protocol";
import { rpcCall, useHostEvent } from "../hooks/useVsCodeRpc";

interface CookiePanelProps {
  initialState: CookiePanelInitState;
}

export const CookiePanel: React.FC<CookiePanelProps> = ({ initialState }) => {
  const [cookies, setCookies] = useState<StoredCookie[]>(initialState.cookies);
  const [filter, setFilter] = useState("");

  const handleHostEvent = useCallback((event: HostEventPayload) => {
    if (event.type === "cookies/updated") {
      setCookies(event.cookies);
    }
  }, []);

  useHostEvent(handleHostEvent);

  const groupedByDomain = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const map = new Map<string, StoredCookie[]>();
    for (const c of cookies) {
      if (
        q &&
        !c.domain.toLowerCase().includes(q) &&
        !c.name.toLowerCase().includes(q) &&
        !c.value.toLowerCase().includes(q)
      ) {
        continue;
      }
      const list = map.get(c.domain) ?? [];
      list.push(c);
      map.set(c.domain, list);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [cookies, filter]);

  const deleteSingle = async (cookieId: string): Promise<void> => {
    const res = await rpcCall<{ cookies: StoredCookie[] }>({
      type: "cookies/delete",
      cookieId,
    });
    setCookies(res.cookies);
  };

  const deleteDomain = async (domain: string): Promise<void> => {
    const res = await rpcCall<{ cookies: StoredCookie[] }>({
      type: "cookies/delete",
      domain,
    });
    setCookies(res.cookies);
  };

  const clearAll = async (): Promise<void> => {
    const res = await rpcCall<{ cookies: StoredCookie[] }>({
      type: "cookies/delete",
      clearAll: true,
    });
    setCookies(res.cookies);
  };

  return (
    <div className="tupa-shell">
      <div className="tupa-panel-header">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <strong style={{ fontSize: 15 }}>Cookie Manager</strong>
          <span className="tupa-scope-badge">{cookies.length} cookies</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            type="text"
            className="tupa-input"
            style={{ width: 220 }}
            value={filter}
            placeholder="Filter by domain or name…"
            onChange={(e) => setFilter(e.target.value)}
          />
          <button
            type="button"
            className="tupa-btn tupa-btn-danger"
            disabled={cookies.length === 0}
            onClick={() => void clearAll()}
          >
            Clear All
          </button>
        </div>
      </div>

      <div className="tupa-tab-body">
        {groupedByDomain.length === 0 ? (
          <div className="tupa-empty-state">
            {cookies.length === 0
              ? "No cookies stored yet. Send requests that return Set-Cookie headers to populate the Cookie Jar."
              : "No cookies match your filter."}
          </div>
        ) : (
          groupedByDomain.map(([domain, domainCookies]) => (
            <details
              key={domain}
              open
              style={{
                border: "1px solid var(--tupa-border)",
                borderRadius: 4,
                padding: "8px 10px",
              }}
            >
              <summary
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  cursor: "pointer",
                  fontWeight: 600,
                }}
              >
                <span>
                  {domain}{" "}
                  <span className="tupa-tab-count" style={{ marginLeft: 4 }}>
                    {domainCookies.length}
                  </span>
                </span>
                <button
                  type="button"
                  className="tupa-btn tupa-btn-secondary tupa-btn-sm"
                  onClick={(e) => {
                    e.preventDefault();
                    void deleteDomain(domain);
                  }}
                >
                  Delete Domain
                </button>
              </summary>

              <table className="tupa-kv-table" style={{ marginTop: 8 }}>
                <thead>
                  <tr>
                    <th style={{ width: "22%" }}>Name</th>
                    <th style={{ width: "28%" }}>Value</th>
                    <th style={{ width: "12%" }}>Path</th>
                    <th style={{ width: "18%" }}>Expires</th>
                    <th style={{ width: "14%" }}>Flags</th>
                    <th style={{ width: 64 }} />
                  </tr>
                </thead>
                <tbody>
                  {domainCookies.map((c) => (
                    <tr key={c.id} className="tupa-kv-row">
                      <td style={{ fontFamily: "var(--tupa-font-code)", fontWeight: 600 }}>
                        {c.name}
                      </td>
                      <td
                        style={{
                          fontFamily: "var(--tupa-font-code)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                        title={c.value}
                      >
                        {c.value}
                      </td>
                      <td style={{ fontFamily: "var(--tupa-font-code)", fontSize: 11 }}>
                        {c.path}
                      </td>
                      <td style={{ fontSize: 11, color: "var(--tupa-muted)" }}>
                        {c.expires ? new Date(c.expires).toLocaleString() : "Session"}
                      </td>
                      <td style={{ fontSize: 11 }}>
                        {[
                          c.httpOnly ? "HttpOnly" : null,
                          c.secure ? "Secure" : null,
                          c.sameSite ? `SameSite=${c.sameSite}` : null,
                        ]
                          .filter(Boolean)
                          .join(", ") || "—"}
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <button
                          type="button"
                          className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                          title="Copy value"
                          onClick={() =>
                            void rpcCall({ type: "ui/copyToClipboard", text: c.value })
                          }
                        >
                          Copy
                        </button>
                        <button
                          type="button"
                          className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                          title="Delete cookie"
                          onClick={() => void deleteSingle(c.id)}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ))
        )}
      </div>
    </div>
  );
};
