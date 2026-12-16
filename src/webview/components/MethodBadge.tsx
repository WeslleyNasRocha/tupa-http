import React from "react";
import { getMethodColorToken, getShortMethodLabel } from "../../shared/constants";

interface MethodBadgeProps {
  method: string;
  compact?: boolean;
}

export const MethodBadge: React.FC<MethodBadgeProps> = ({ method, compact = false }) => {
  const color = getMethodColorToken(method);
  const label = compact ? getShortMethodLabel(method) : method.toUpperCase();
  return (
    <span
      style={{
        display: "inline-block",
        fontFamily: "var(--tupa-font-code)",
        fontSize: "11px",
        fontWeight: 700,
        color,
        minWidth: compact ? "38px" : undefined,
        textAlign: compact ? "center" : undefined,
      }}
    >
      {label}
    </span>
  );
};
