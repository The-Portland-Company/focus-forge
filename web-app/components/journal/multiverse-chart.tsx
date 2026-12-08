"use client";

// Draws the Journal's Multiverse timeline from the layout the server computed
// (lib/journal/multiverse.ts). Scrolls horizontally on narrow screens.
import { JOURNAL_CATEGORY_META } from "@/lib/journal/types";
import type {
  MultiverseLayout,
  MultiverseSegment,
  Point,
} from "@/lib/journal/multiverse";

/** Cubic curve with horizontal tangents at both ends (straight when level). */
function curve(from: Point, to: Point): string {
  if (from.y === to.y) return `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  const dx = Math.max(Math.abs(to.x - from.x) * 0.5, 60);
  const dir = to.x >= from.x ? 1 : -1;
  return `M ${from.x} ${from.y} C ${from.x + dx * dir} ${from.y}, ${to.x - dx * dir} ${to.y}, ${to.x} ${to.y}`;
}

const truncate = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

function Segments({
  segments,
  color,
  width,
}: {
  segments: MultiverseSegment[];
  color: string;
  width: number;
}) {
  return (
    <>
      {segments.map((s, i) => (
        <path
          key={i}
          d={curve(s.from, s.to)}
          fill="none"
          stroke={color}
          strokeWidth={width}
          strokeLinecap="round"
          strokeDasharray={s.dashed ? "2 9" : undefined}
          opacity={s.dashed ? 0.75 : 1}
        />
      ))}
    </>
  );
}

export function MultiverseChart({
  layout,
  onSelect,
}: {
  layout: MultiverseLayout;
  onSelect: (entryId: string) => void;
}) {
  const { width, height, primeY, nowX } = layout;

  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Multiverse timeline of journal threads diverging from and converging into the main line"
        className="block"
      >
        <defs>
          <linearGradient id="journal-future" x1="0" x2="1">
            <stop offset="0" stopColor="#fbbf24" stopOpacity="0.07" />
            <stop offset="1" stopColor="#fbbf24" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Possible futures zone */}
        <rect x={nowX} y={0} width={width - nowX} height={height} fill="url(#journal-future)" />

        {/* Column markers */}
        {layout.markers.map((m) => (
          <text
            key={`${m.x}-${m.label}`}
            x={m.x}
            y={20}
            textAnchor={m.label === "Now" ? "middle" : "start"}
            className={m.label === "Now" ? "fill-amber-300" : "fill-zinc-500"}
            fontSize={11}
            fontWeight={m.label === "Now" ? 600 : 400}
            letterSpacing={0.4}
          >
            {m.label.toUpperCase()}
          </text>
        ))}
        <line
          x1={nowX}
          x2={nowX}
          y1={28}
          y2={height - 12}
          stroke="#fbbf24"
          strokeOpacity={0.45}
          strokeDasharray="3 5"
        />

        {/* Thread names in the left gutter */}
        {layout.threads.map((t) => (
          <text
            key={`label-${t.name}`}
            x={14}
            y={t.y + 4}
            fontSize={12}
            fontWeight={600}
            fill={t.color}
          >
            {truncate(t.name, 18)}
          </text>
        ))}
        <text x={14} y={primeY + 4} fontSize={12} fontWeight={600} className="fill-zinc-300">
          Main line
        </text>

        {/* Branches, then the prime line on top of where they leave and rejoin it */}
        {layout.threads.map((t) => (
          <Segments key={t.name} segments={t.segments} color={t.color} width={2.5} />
        ))}
        {layout.links.map((l) => (
          <path
            key={`${l.fromId}-${l.toId}`}
            d={curve(l.from, l.to)}
            fill="none"
            stroke={l.color}
            strokeWidth={l.merge ? 2.5 : 1.5}
            strokeLinecap="round"
            strokeDasharray={l.dashed ? "2 9" : undefined}
            opacity={l.merge ? 0.75 : 0.5}
          />
        ))}
        <Segments segments={layout.prime} color="#e4e4e7" width={3.5} />

        {/* Entries */}
        {layout.nodes.map((n) => {
          const fill = JOURNAL_CATEGORY_META[n.category].color;
          return (
            <g
              key={n.id}
              role="button"
              tabIndex={0}
              className="cursor-pointer outline-none [&:focus-visible>circle]:stroke-white [&:hover>circle]:stroke-white"
              onClick={() => onSelect(n.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(n.id);
                }
              }}
            >
              <title>{`${JOURNAL_CATEGORY_META[n.category].label}: ${n.title}`}</title>
              <circle
                cx={n.x}
                cy={n.y}
                r={7}
                fill={n.future ? "#09090b" : fill}
                stroke={n.future ? fill : "#09090b"}
                strokeWidth={2.5}
              />
              <text
                x={n.x}
                y={n.labelAbove ? n.y - 15 : n.y + 24}
                textAnchor="middle"
                fontSize={11}
                className="fill-zinc-200"
              >
                {truncate(n.title, 27)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
