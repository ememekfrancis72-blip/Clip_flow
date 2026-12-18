"use client";

import { useRef } from "react";
import { cx } from "./ui";

export type ClipBarProps = {
  /** Position in seconds from the left of the timeline. */
  left: number;
  /** Width in seconds. */
  width: number;
  name: string;
  selected: boolean;
  locked?: boolean;
  /** Seconds per pixel, so the parent computes positions and handles in one place. */
  secondsPerPx: number;
  onSelect: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDragStart: (event: React.MouseEvent<HTMLButtonElement>, offsetPx: number) => void;
  onTrimStart: (event: React.MouseEvent<HTMLElement>) => void;
  onTrimEnd: (event: React.MouseEvent<HTMLElement>) => void;
  onSplit: (event: React.MouseEvent<HTMLButtonElement>) => void;
};

export function ClipBar({
  left,
  width,
  name,
  selected,
  locked = false,
  secondsPerPx,
  onSelect,
  onDragStart,
  onTrimStart,
  onTrimEnd,
  onSplit,
}: ClipBarProps) {
  const handlePx = 10 / secondsPerPx; // 10 px hit area in timeline units
  return (
    <div
      className="pointer-events-none absolute inset-y-0 flex"
      style={{ left: `${left}px`, width: `${width}px` }}
      role="presentation"
    >
      <button
        type="button"
        disabled={locked}
        aria-label={`${name}. Click to cut at the playhead. Use the side handles to trim.`}
        className={cx(
          "group relative h-full min-w-0 flex-1 cursor-pointer select-none overflow-hidden rounded-md text-left transition",
          selected ? "ring-2 ring-violet-400" : "hover:brightness-110",
        )}
        onMouseDown={(event) => {
          if (locked) return;
          onSelect(event);
          // Dragging the body moves the clip. The handles stop propagation.
          if (event.target === event.currentTarget) onDragStart(event, event.clientX - left);
        }}
        onDoubleClick={onSplit}
        onMouseDownCapture={(event) => event.stopPropagation()}
      >
        <div className="absolute inset-0 opacity-20" style={{ backgroundImage: "repeating-linear-gradient(90deg, #fff 0 1px, transparent 1px 12px)" }} />
        <span className="relative z-10 block truncate px-2 text-[0.66rem] font-semibold text-white drop-shadow">
          {name}
        </span>
      </button>

      {/* trim handles: 10 px wide. They stop propagation, so the body never drags. */}
      <span
        role="separator"
        aria-orientation="vertical"
        aria-label="Trim start"
        className="absolute inset-y-0 left-0 w-2.5 cursor-ew-resize rounded-l-md bg-violet-300/40 hover:bg-violet-300/80"
        onMouseDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onTrimStart(event);
        }}
        onDoubleClick={(event) => event.stopPropagation()}
      />
      <span
        role="separator"
        aria-orientation="vertical"
        aria-label="Trim end"
        className="absolute inset-y-0 right-0 w-2.5 cursor-ew-resize rounded-r-md bg-violet-300/40 hover:bg-violet-300/80"
        onMouseDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onTrimEnd(event);
        }}
        onDoubleClick={(event) => event.stopPropagation()}
      />
      <span className="pointer-events-none absolute bottom-0 left-0 right-0 h-0.5 bg-white/30" />
    </div>
  );
}