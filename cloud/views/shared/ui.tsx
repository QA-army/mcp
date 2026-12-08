import type { CSSProperties, ReactNode } from "react";

export interface ThemePalette {
  readonly bg: string;
  readonly cardBg: string;
  readonly subtleBg: string;
  readonly border: string;
  readonly text: string;
  readonly muted: string;
  readonly primaryBg: string;
  readonly primaryText: string;
  readonly secondaryBg: string;
  readonly secondaryText: string;
}

export function paletteFor(theme: "light" | "dark"): ThemePalette {
  if (theme === "dark") {
    return {
      bg: "#0b0d10",
      cardBg: "#12161c",
      subtleBg: "#181d25",
      border: "#2b313a",
      text: "#f4f5f7",
      muted: "#a9b2bf",
      primaryBg: "#f4f5f7",
      primaryText: "#0b0d10",
      secondaryBg: "#1b212a",
      secondaryText: "#f4f5f7",
    };
  }
  return {
    bg: "#f7f8fa",
    cardBg: "#ffffff",
    subtleBg: "#f0f2f5",
    border: "#d0d7de",
    text: "#11161d",
    muted: "#57606a",
    primaryBg: "#11161d",
    primaryText: "#ffffff",
    secondaryBg: "#eef1f4",
    secondaryText: "#11161d",
  };
}

export function statusColors(status: string, theme: "light" | "dark"): { bg: string; fg: string; border: string } {
  const normalized = status.toUpperCase();
  const dark = theme === "dark";
  if (normalized === "PASSED") {
    return dark
      ? { bg: "#10281b", fg: "#6ee7a8", border: "#236b43" }
      : { bg: "#e8f8ef", fg: "#116337", border: "#7fd4a6" };
  }
  if (normalized === "FAILED" || normalized === "ERROR") {
    return dark
      ? { bg: "#2d1216", fg: "#fca5a5", border: "#7f1d1d" }
      : { bg: "#fef2f2", fg: "#991b1b", border: "#fca5a5" };
  }
  if (normalized === "CANCELLED") {
    return dark
      ? { bg: "#22262e", fg: "#cbd5e1", border: "#475569" }
      : { bg: "#f1f5f9", fg: "#475569", border: "#cbd5e1" };
  }
  return dark
    ? { bg: "#172336", fg: "#93c5fd", border: "#1e40af" }
    : { bg: "#eff6ff", fg: "#1d4ed8", border: "#93c5fd" };
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.round(ms / 100) / 10;
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${mins}m ${rem}s`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SquareShell({
  theme,
  children,
}: {
  readonly theme: "light" | "dark";
  readonly children: ReactNode;
}) {
  const p = paletteFor(theme);
  const style: CSSProperties = {
    borderRadius: 0,
    backgroundColor: p.bg,
    color: p.text,
    padding: "14px",
    fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif",
    fontSize: "13px",
    lineHeight: 1.45,
  };
  return <div style={style}>{children}</div>;
}

export function SquareCard({
  palette,
  children,
}: {
  readonly palette: ThemePalette;
  readonly children: ReactNode;
}) {
  return (
    <div
      style={{
        borderRadius: 0,
        backgroundColor: palette.cardBg,
        border: `1px solid ${palette.border}`,
        padding: "16px",
      }}
    >
      {children}
    </div>
  );
}

export function SquareBadge({
  label,
  status,
  theme,
}: {
  readonly label: string;
  readonly status: string;
  readonly theme: "light" | "dark";
}) {
  const c = statusColors(status, theme);
  return (
    <span
      style={{
        borderRadius: 0,
        display: "inline-block",
        padding: "2px 8px",
        fontSize: "11px",
        fontWeight: 700,
        letterSpacing: "0.04em",
        textTransform: "uppercase",
        backgroundColor: c.bg,
        color: c.fg,
        border: `1px solid ${c.border}`,
      }}
    >
      {label}
    </span>
  );
}

export function SquareButton({
  palette,
  label,
  onClick,
  variant = "primary",
  disabled = false,
}: {
  readonly palette: ThemePalette;
  readonly label: string;
  readonly onClick: () => void;
  readonly variant?: "primary" | "secondary";
  readonly disabled?: boolean;
}) {
  const isPrimary = variant === "primary";
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={{
        borderRadius: 0,
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.6 : 1,
        padding: "8px 14px",
        fontSize: "12px",
        fontWeight: 600,
        border: `1px solid ${isPrimary ? palette.primaryBg : palette.border}`,
        backgroundColor: isPrimary ? palette.primaryBg : palette.secondaryBg,
        color: isPrimary ? palette.primaryText : palette.secondaryText,
      }}
    >
      {label}
    </button>
  );
}
