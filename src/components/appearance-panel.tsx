import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { Panel } from "@/components/ui/panel";
import { applyTheme } from "@/lib/appearance/apply";
import { getAppearance, setMyTheme } from "@/lib/appearance/functions";
import type { Appearance } from "@/lib/appearance/store.server";
import { THEMES, type ThemeId } from "@/lib/appearance/types";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";

/** Settings → Theme: each person picks their own theme. Everyone starts on Honey. */
export function AppearancePanel() {
  const [state, setState] = useState<Appearance | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getAppearance()
      .then(setState)
      .catch((err: unknown) => setError(friendlyError(err, "Could not load your theme.")));
  }, []);

  async function choose(theme: ThemeId) {
    setBusy(true);
    setError(null);
    try {
      const next = await setMyTheme({ data: { theme } });
      setState(next);
      applyTheme(next.theme);
    } catch (err) {
      setError(friendlyError(err, "Could not save your theme. Try again."));
    } finally {
      setBusy(false);
    }
  }

  if (!state) return error ? <p className="text-sm text-down">{error}</p> : null;

  return (
    <div className="flex flex-col gap-6">
      <Panel title="Your theme">
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted">
            Everyone starts on Honey. The theme you pick is yours, on every computer you sign in
            from, and only changes how PortBee looks: the tools work the same in every theme.
          </p>
          <div
            className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4"
            role="radiogroup"
            aria-label="Your theme"
          >
            {THEMES.map((theme) => (
              <ThemeCard
                key={theme.id}
                theme={theme.id}
                label={theme.name}
                detail={theme.detail}
                checked={state.theme === theme.id}
                disabled={busy}
                onPick={() => void choose(theme.id)}
              />
            ))}
          </div>
        </div>
      </Panel>
      {error ? <p className="text-sm text-down">{error}</p> : null}
    </div>
  );
}

type Sample = {
  bg: string;
  side: string;
  sideActive: string;
  surface: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  accentFg: string;
  badge: string;
  up: string;
  font: string;
  mono: string;
  width: number;
  radius: number;
  shadow: string;
};

/** Each look in miniature, drawn with its own colours, fonts and lines. */
const SAMPLES: Record<ThemeId, Sample> = {
  honey: {
    bg: "#faf6ec",
    side: "#17191e",
    sideActive: "#f5b82e",
    surface: "#ffffff",
    ink: "#17191e",
    muted: "#5a5850",
    line: "#ece3cf",
    accent: "#17191e",
    accentFg: "#f5b82e",
    badge: "#fdefc6",
    up: "#1f9a55",
    font: "var(--font-sans)",
    mono: "var(--font-mono)",
    width: 1,
    radius: 8,
    shadow: "none",
  },
  "honey-dark": {
    bg: "#111215",
    side: "#0b0c0e",
    sideActive: "#f5b82e",
    surface: "#191b1f",
    ink: "#f4f1ea",
    muted: "#a8a397",
    line: "#2a2c32",
    accent: "#f5b82e",
    accentFg: "#17191e",
    badge: "#3a2f14",
    up: "#3fd17a",
    font: "var(--font-sans)",
    mono: "var(--font-mono)",
    width: 1,
    radius: 8,
    shadow: "none",
  },
  classic: {
    bg: "#f7f8fa",
    side: "#0f1a28",
    sideActive: "#38bdf8",
    surface: "#ffffff",
    ink: "#14202e",
    muted: "#566376",
    line: "#e1e6ec",
    accent: "#0e7490",
    accentFg: "#ffffff",
    badge: "#e2f3f7",
    up: "#178a4b",
    font: "var(--font-sans)",
    mono: "var(--font-mono)",
    width: 1,
    radius: 8,
    shadow: "none",
  },
  "classic-dark": {
    bg: "#0c1218",
    side: "#090f16",
    sideActive: "#38bdf8",
    surface: "#121a23",
    ink: "#e6ecf3",
    muted: "#9aa8b9",
    line: "#213041",
    accent: "#3bb4d0",
    accentFg: "#04222c",
    badge: "#11313c",
    up: "#3fd283",
    font: "var(--font-sans)",
    mono: "var(--font-mono)",
    width: 1,
    radius: 8,
    shadow: "none",
  },
  bold: {
    bg: "#fff8ec",
    side: "#fff8ec",
    sideActive: "#ffd966",
    surface: "#ffffff",
    ink: "#141414",
    muted: "#4f4a40",
    line: "#141414",
    accent: "#141414",
    accentFg: "#ffd966",
    badge: "#cbb3ff",
    up: "#1f8a5a",
    font: "'Schibsted Grotesk', sans-serif",
    mono: "'Space Mono', monospace",
    width: 2.5,
    radius: 12,
    shadow: "4px 4px 0 #141414",
  },
  cards: {
    bg: "#e6dfd0",
    side: "#e6dfd0",
    sideActive: "#fffdf7",
    surface: "#fffef9",
    ink: "#22262e",
    muted: "#555b66",
    line: "#2a2e36",
    accent: "#24427a",
    accentFg: "#fffdf7",
    badge: "#ffe680",
    up: "#2f7a46",
    font: "'Bricolage Grotesque', sans-serif",
    mono: "'DM Mono', monospace",
    width: 1.5,
    radius: 6,
    shadow: "3px 4px 0 #cfc5b0",
  },
};

/** One choice, with a small sample drawn in that look. */
function ThemeCard({
  theme,
  label,
  detail,
  checked,
  disabled,
  onPick,
}: {
  theme: ThemeId;
  label: string;
  detail: string;
  checked: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const s = SAMPLES[theme];
  const outline = `${s.width}px solid ${s.line}`;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      onClick={onPick}
      className={cn(
        "flex flex-col overflow-hidden rounded-lg border text-left transition-colors",
        checked ? "border-accent ring-2 ring-accent" : "border-border-strong hover:border-accent",
      )}
    >
      <div
        className="flex h-36 w-full gap-3 p-3"
        style={{ background: s.bg, color: s.ink, fontFamily: s.font }}
        aria-hidden="true"
      >
        <div
          className="flex w-14 shrink-0 flex-col gap-1.5 p-1"
          style={{ background: s.side, borderRadius: 4 }}
        >
          <span
            className="h-3.5"
            style={{
              background: s.sideActive,
              borderRadius: Math.min(s.radius, 6),
              border: s.width > 1 ? outline : "none",
            }}
          />
          <span
            className="h-3.5 opacity-40"
            style={{ background: s.muted, borderRadius: Math.min(s.radius, 6) }}
          />
          <span
            className="h-3.5 opacity-40"
            style={{ background: s.muted, borderRadius: Math.min(s.radius, 6) }}
          />
        </div>
        <div
          className="flex min-w-0 flex-1 flex-col gap-1.5 p-2.5"
          style={{
            background: s.surface,
            border: outline,
            borderRadius: s.radius,
            boxShadow: s.shadow,
          }}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[13px] font-bold">Floor 2</span>
            <span
              className="rounded px-1.5 text-[11px] font-semibold"
              style={{
                background: s.badge,
                color: s.ink,
                border: s.width > 1 ? `1.5px solid ${s.line}` : "none",
                borderRadius: 999,
              }}
            >
              VLAN 20
            </span>
          </div>
          <span className="truncate text-[11px]" style={{ fontFamily: s.mono, color: s.muted }}>
            10.10.10.0/23
          </span>
          <span
            className="flex items-center gap-1.5 text-[11px] font-semibold"
            style={{ color: s.up }}
          >
            <span className="size-2 rounded-full" style={{ background: s.up }} />
            Up
          </span>
          <span
            className="mt-auto self-start px-2.5 py-1 text-[11px] font-bold"
            style={{
              background: s.accent,
              color: s.accentFg,
              borderRadius: Math.min(s.radius, 10),
              border: s.width > 1 ? outline : "none",
              boxShadow: s.width > 1 ? `2px 2px 0 ${s.line}` : "none",
            }}
          >
            Scan
          </span>
        </div>
      </div>
      <div className="flex items-start justify-between gap-2 border-t border-border bg-surface px-3 py-2.5">
        <span>
          <span className="block text-sm font-medium text-fg">{label}</span>
          <span className="block text-xs text-muted">{detail}</span>
        </span>
        {checked ? (
          <Check className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
        ) : null}
      </div>
    </button>
  );
}
