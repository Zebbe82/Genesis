"use client";

import { MAX_TARGET } from "@/lib/models";

// More travel for small batches, with exact numeric entry across the whole range.
const STOPS = [[0, 1], [1600, 25], [3200, 50], [4800, 100], [6600, 250], [8400, 500], [10000, MAX_TARGET]] as const;

function interpolate(value: number, input: 0 | 1, output: 0 | 1): number {
  for (let index = 1; index < STOPS.length; index += 1) {
    const lower = STOPS[index - 1];
    const upper = STOPS[index];
    if (value <= upper[input]) {
      return lower[output] + (value - lower[input]) / (upper[input] - lower[input]) * (upper[output] - lower[output]);
    }
  }
  return STOPS[STOPS.length - 1][output];
}

function clamp(value: number): number {
  return Math.min(MAX_TARGET, Math.max(1, Math.round(value)));
}

export function KeepTarget({ value, onChange, label = "Good images to keep" }: { value: number; onChange: (value: number) => void; label?: string }) {
  const count = clamp(value);
  const position = Math.round(interpolate(count, 1, 0));

  return (
    <div id="good-count" className="studio-target">
      <div>
        <label htmlFor="good-count-custom" className="text-sm font-semibold text-foreground">{label}</label>
        <p id="good-count-hint" className="text-xs text-muted-foreground">Batch target · 1–{MAX_TARGET}</p>
      </div>
      <input
        id="good-count-custom"
        type="number"
        min={1}
        max={MAX_TARGET}
        step={1}
        value={value || ""}
        onChange={(event) => onChange(event.target.value === "" ? 0 : clamp(Number(event.target.value)))}
        onBlur={() => onChange(count)}
        aria-describedby="good-count-hint"
        className="keep-target-number"
      />
      <div className="keep-target-slider">
        <div className="keep-target-range-wrap">
          <div className="keep-target-track" aria-hidden="true">
            <div className="keep-target-fill" style={{ transform: `scaleX(${position / 10000})` }} />
          </div>
          <input
            id="good-count-slider"
            type="range"
            min={0}
            max={10000}
            step={1}
            value={position}
            aria-label={label + " slider"}
            aria-valuemin={1}
            aria-valuemax={MAX_TARGET}
            aria-valuenow={count}
            aria-valuetext={`${count} ${count === 1 ? "image" : "images"}`}
            aria-describedby="good-count-hint"
            onChange={(event) => onChange(clamp(interpolate(Number(event.target.value), 0, 1)))}
            onKeyDown={(event) => {
              const delta: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 };
              if (event.key in delta) {
                event.preventDefault();
                onChange(clamp(count + delta[event.key]));
              } else if (event.key === "Home" || event.key === "End") {
                event.preventDefault();
                onChange(event.key === "Home" ? 1 : MAX_TARGET);
              }
            }}
            className="keep-target-range"
          />
        </div>
        <div className="keep-target-ticks" aria-hidden="true">
          {STOPS.map(([offset, label]) => <span key={offset} style={{ left: `${offset / 100}%` }}>{label}</span>)}
        </div>
      </div>
    </div>
  );
}
