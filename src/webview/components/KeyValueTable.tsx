import React, { useId, useState } from "react";
import { safeUrlDecode, safeUrlEncode } from "../../core/http/url";
import {
  createKeyValueItem,
  type KeyValueItem,
  type ResolvedVariablePreview,
} from "../../shared/models";

interface KeyValueTableProps {
  items: KeyValueItem[];
  onChange: (items: KeyValueItem[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  keySuggestions?: readonly string[];
  showEncodeDecode?: boolean;
  readOnlyKeys?: boolean;
  allowAddRemove?: boolean;
  resolvedVariables?: Record<string, ResolvedVariablePreview>;
}

export const KeyValueTable: React.FC<KeyValueTableProps> = ({
  items,
  onChange,
  keyPlaceholder = "Key",
  valuePlaceholder = "Value",
  keySuggestions,
  showEncodeDecode = false,
  readOnlyKeys = false,
  allowAddRemove = true,
}) => {
  const datalistId = useId();
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // Always show a trailing empty row when adding rows is allowed
  const displayRows: KeyValueItem[] = allowAddRemove
    ? [...items, createKeyValueItem("", "", true)]
    : items;

  const updateRow = (index: number, patch: Partial<KeyValueItem>): void => {
    if (index === items.length && allowAddRemove) {
      const nextItem = createKeyValueItem(
        patch.name ?? "",
        patch.value ?? "",
        patch.enabled ?? true,
      );
      if (nextItem.name !== "" || nextItem.value !== "") {
        onChange([...items, nextItem]);
      }
      return;
    }

    const next = items.map((item, i) => (i === index ? { ...item, ...patch } : item));
    onChange(next);
  };

  const removeRow = (index: number): void => {
    onChange(items.filter((_, i) => i !== index));
  };

  const handleDrop = (targetIdx: number): void => {
    if (dragIdx === null || dragIdx === targetIdx || targetIdx >= items.length) {
      setDragIdx(null);
      return;
    }
    const next = [...items];
    const [moved] = next.splice(dragIdx, 1);
    if (moved) {
      next.splice(targetIdx, 0, moved);
      onChange(next);
    }
    setDragIdx(null);
  };

  return (
    <div>
      {keySuggestions && keySuggestions.length > 0 && (
        <datalist id={datalistId}>
          {keySuggestions.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      )}
      <table className="tupa-kv-table">
        <thead>
          <tr>
            {allowAddRemove && <th style={{ width: 24 }} />}
            {allowAddRemove && <th style={{ width: 28 }} />}
            <th style={{ width: "38%" }}>{keyPlaceholder}</th>
            <th>{valuePlaceholder}</th>
            {(showEncodeDecode || allowAddRemove) && (
              <th style={{ width: showEncodeDecode ? 96 : 36 }} />
            )}
          </tr>
        </thead>
        <tbody>
          {displayRows.map((row, idx) => {
            const isTrailing = allowAddRemove && idx === items.length;
            return (
              <tr
                key={isTrailing ? "trailing-new-row" : row.id}
                className={`tupa-kv-row ${!row.enabled && !isTrailing ? "disabled" : ""}`}
                draggable={!isTrailing && allowAddRemove}
                onDragStart={() => setDragIdx(idx)}
                onDragOver={(e) => {
                  if (!isTrailing && allowAddRemove) e.preventDefault();
                }}
                onDrop={() => handleDrop(idx)}
              >
                {allowAddRemove && (
                  <td className="tupa-drag-handle" title="Drag to reorder">
                    {isTrailing ? "" : "⋮⋮"}
                  </td>
                )}
                {allowAddRemove && (
                  <td style={{ textAlign: "center" }}>
                    {!isTrailing && (
                      <input
                        type="checkbox"
                        checked={row.enabled}
                        aria-label={`Enable ${row.name || "row"}`}
                        onChange={(e) => updateRow(idx, { enabled: e.target.checked })}
                      />
                    )}
                  </td>
                )}
                <td>
                  <input
                    type="text"
                    className="tupa-input mono"
                    list={keySuggestions ? datalistId : undefined}
                    value={row.name}
                    readOnly={readOnlyKeys}
                    placeholder={keyPlaceholder}
                    spellCheck={false}
                    onChange={(e) => updateRow(idx, { name: e.target.value })}
                  />
                </td>
                <td>
                  <input
                    type="text"
                    className="tupa-input mono"
                    value={row.value}
                    placeholder={valuePlaceholder}
                    spellCheck={false}
                    onChange={(e) =>
                      updateRow(idx, {
                        value: e.target.value,
                        description: undefined,
                      })
                    }
                  />
                </td>
                {(showEncodeDecode || allowAddRemove) && (
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    {!isTrailing && showEncodeDecode && (
                      <>
                        <button
                          type="button"
                          className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                          title="URL Encode value"
                          onClick={() => updateRow(idx, { value: safeUrlEncode(row.value) })}
                        >
                          %
                        </button>
                        <button
                          type="button"
                          className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                          title="URL Decode value"
                          onClick={() => updateRow(idx, { value: safeUrlDecode(row.value) })}
                        >
                          Aa
                        </button>
                      </>
                    )}
                    {!isTrailing && allowAddRemove && (
                      <button
                        type="button"
                        className="tupa-btn tupa-btn-ghost tupa-btn-sm"
                        title="Delete row"
                        onClick={() => removeRow(idx)}
                      >
                        ✕
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
