import { useEffect, useRef, useState } from "react";
import { formatMs } from "@/lib/diag/format";

export type ChartPoint = { n: number; ms: number | null; note?: string | null };

const HEIGHT = 220;
const MARGIN = { left: 46, right: 14, top: 24, bottom: 26 };

/** Round up to a tidy axis maximum: 1, 2, 5, 10, 20, 50, 100 and so on. */
function niceCeil(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  const fraction = value / power;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * power;
}

/** A live latency graph. Lost replies show as red marks. Hover for the exact value. */
export function LatencyChart({
  points,
  windowSize = 120,
}: {
  points: ChartPoint[];
  windowSize?: number;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const element = holder.current;
    if (!element) return;
    const watch = new ResizeObserver(() => setWidth(Math.max(280, element.clientWidth)));
    watch.observe(element);
    setWidth(Math.max(280, element.clientWidth));
    return () => watch.disconnect();
  }, []);

  const visible = points.slice(-windowSize);
  const plotWidth = width - MARGIN.left - MARGIN.right;
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const values = visible
    .map((point) => point.ms)
    .filter((value): value is number => value !== null);
  const top = niceCeil(Math.max(values.length ? Math.max(...values) : 1, 1) * 1.15);

  // Early in a run the graph stretches to fill its width, then settles into a fixed window.
  const span = Math.min(windowSize, Math.max(visible.length, 30));
  const x = (index: number) => MARGIN.left + (span <= 1 ? 0 : (index / (span - 1)) * plotWidth);
  const y = (ms: number) => MARGIN.top + plotHeight - (ms / top) * plotHeight;
  const baseline = MARGIN.top + plotHeight;

  // Consecutive answered samples form one line; a lost sample breaks the line.
  const segments: { index: number; ms: number }[][] = [];
  let current: { index: number; ms: number }[] = [];
  visible.forEach((point, index) => {
    if (point.ms === null) {
      if (current.length) segments.push(current);
      current = [];
    } else {
      current.push({ index, ms: point.ms });
    }
  });
  if (current.length) segments.push(current);

  const ticks = [0, 1, 2, 3].map((i) => (top * i) / 3);
  const tickLabel = (value: number) => (top < 10 ? value.toFixed(1) : String(Math.round(value)));

  function move(event: React.MouseEvent<HTMLDivElement>) {
    if (visible.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - rect.left - MARGIN.left) / plotWidth;
    const index = Math.round(ratio * (span - 1));
    setHover(index >= 0 && index < visible.length ? index : null);
  }

  const hovered = hover !== null ? visible[hover] : null;
  const hoverX = hover !== null ? x(hover) : 0;

  return (
    <div
      ref={holder}
      className="relative w-full select-none"
      onMouseMove={move}
      onMouseLeave={() => setHover(null)}
    >
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label="Latency over time"
        className="block"
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={MARGIN.left}
              x2={width - MARGIN.right}
              y1={y(tick)}
              y2={y(tick)}
              className="stroke-border"
              strokeWidth={1}
            />
            <text
              x={MARGIN.left - 8}
              y={y(tick) + 4}
              textAnchor="end"
              className="fill-muted text-[11px]"
            >
              {tickLabel(tick)}
            </text>
          </g>
        ))}
        <text x={MARGIN.left - 8} y={11} textAnchor="end" className="fill-muted text-[11px]">
          ms
        </text>

        {visible.map((point, index) =>
          point.ms === null ? (
            <g key={`lost-${point.n}`}>
              <line
                x1={x(index)}
                x2={x(index)}
                y1={MARGIN.top}
                y2={baseline}
                className="stroke-down/30"
                strokeWidth={2}
              />
              <circle cx={x(index)} cy={baseline - 3} r={3} className="fill-down" />
            </g>
          ) : null,
        )}

        {segments.map((segment) => {
          const line = segment
            .map((p, i) => `${i === 0 ? "M" : "L"}${x(p.index).toFixed(1)} ${y(p.ms).toFixed(1)}`)
            .join(" ");
          const area = `${line} L${x(segment[segment.length - 1].index).toFixed(1)} ${baseline} L${x(segment[0].index).toFixed(1)} ${baseline} Z`;
          return (
            <g key={segment[0].index}>
              <path d={area} className="fill-accent/10" />
              <path
                d={line}
                className="fill-none stroke-accent"
                strokeWidth={1.75}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {segment.length === 1 ? (
                <circle
                  cx={x(segment[0].index)}
                  cy={y(segment[0].ms)}
                  r={2.5}
                  className="fill-accent"
                />
              ) : null}
            </g>
          );
        })}

        {hover !== null ? (
          <>
            <line
              x1={hoverX}
              x2={hoverX}
              y1={MARGIN.top}
              y2={baseline}
              className="stroke-faint"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
            {hovered?.ms != null ? (
              <circle
                cx={hoverX}
                cy={y(hovered.ms)}
                r={4}
                className="fill-accent stroke-surface"
                strokeWidth={2}
              />
            ) : null}
          </>
        ) : null}

        <text x={MARGIN.left} y={HEIGHT - 6} className="fill-muted text-[11px]">
          {visible.length >= windowSize ? `${windowSize}s ago` : "start"}
        </text>
        <text
          x={width - MARGIN.right}
          y={HEIGHT - 6}
          textAnchor="end"
          className="fill-muted text-[11px]"
        >
          now
        </text>
      </svg>

      {hovered ? (
        <div
          className="pointer-events-none absolute top-2 z-10 rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs shadow-lg"
          style={{
            left: Math.min(Math.max(hoverX, 70), width - 70),
            transform: "translateX(-50%)",
          }}
        >
          <span className="text-muted">#{hovered.n} · </span>
          {hovered.ms !== null ? (
            <span className="font-mono font-semibold text-fg">{formatMs(hovered.ms)}</span>
          ) : (
            <span className="font-medium text-down">{hovered.note || "No reply"}</span>
          )}
        </div>
      ) : null}
    </div>
  );
}
