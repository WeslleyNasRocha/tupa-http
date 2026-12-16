import React, { useEffect, useRef, useState } from "react";

interface SplitPaneProps {
  orientation: "horizontal" | "vertical";
  first: React.ReactNode;
  second: React.ReactNode;
  initialRatio?: number;
}

export const SplitPane: React.FC<SplitPaneProps> = ({
  orientation,
  first,
  second,
  initialRatio = 0.5,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(initialRatio);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;

    const handleMove = (e: MouseEvent): void => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      if (orientation === "horizontal") {
        const minRatio = Math.min(0.4, 240 / Math.max(rect.width, 480));
        const raw = (e.clientX - rect.left) / rect.width;
        setRatio(Math.max(minRatio, Math.min(1 - minRatio, raw)));
      } else {
        const minRatio = Math.min(0.4, 160 / Math.max(rect.height, 320));
        const raw = (e.clientY - rect.top) / rect.height;
        setRatio(Math.max(minRatio, Math.min(1 - minRatio, raw)));
      }
    };

    const handleUp = (): void => setDragging(false);

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [dragging, orientation]);

  const firstPct = `${(ratio * 100).toFixed(2)}%`;
  const secondPct = `${((1 - ratio) * 100).toFixed(2)}%`;

  return (
    <div ref={containerRef} className={`tupa-split-pane ${orientation}`}>
      <div className="tupa-pane" style={{ flexBasis: firstPct, flexGrow: 0, flexShrink: 0 }}>
        {first}
      </div>
      <div
        role="separator"
        aria-orientation={orientation === "horizontal" ? "vertical" : "horizontal"}
        className={`tupa-splitter ${dragging ? "dragging" : ""}`}
        onMouseDown={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
      />
      <div className="tupa-pane" style={{ flexBasis: secondPct, flexGrow: 1, flexShrink: 1 }}>
        {second}
      </div>
    </div>
  );
};
