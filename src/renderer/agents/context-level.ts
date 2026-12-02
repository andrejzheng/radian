import type { AutoCompactSetting } from "../../shared/contracts";
import { tokens } from "./reduce";

/**
 * Claude Code starts warning 20k tokens before its auto-compact threshold. Small windows get a
 * proportional buffer instead, or the warning would never go away.
 */
const WARNING_BUFFER = 20_000;
const WARNING_BUFFER_SHARE = 0.15;

export type ContextLevel =
  | { level: "ok" }
  /** Nearing pi's automatic compaction. */
  | { level: "warn"; percentLeft: number }
  /** Automatic compaction is off and the window is nearly full. */
  | { level: "low"; percentLeft: number };

/**
 * How close the context is to compaction, the way Claude Code's "% until auto-compact" counts:
 * the share of the threshold still free.
 */
export function contextLevel(used: number | null, window: number, autoCompactAt: number | undefined): ContextLevel {
  if (used === null) return { level: "ok" };
  const limit = autoCompactAt ?? window;
  if (limit <= 0) return { level: "ok" };
  const buffer = Math.min(WARNING_BUFFER, Math.round(limit * WARNING_BUFFER_SHARE));
  if (used < limit - buffer) return { level: "ok" };
  const percentLeft = Math.max(0, Math.round(((limit - used) / limit) * 100));
  return autoCompactAt === undefined ? { level: "low", percentLeft } : { level: "warn", percentLeft };
}

export function autoCompactLabel(setting: AutoCompactSetting): string {
  switch (setting.kind) {
    case "auto":
      return "pi default";
    case "window":
      return `${tokens(setting.tokens)} window`;
    case "percent":
      return `${setting.percent}% of window`;
  }
}

/** Reads "200k", "1.5M", "200000" as a window and "60%" as a share; undefined when neither. */
export function parseAutoCompactInput(text: string): AutoCompactSetting | undefined {
  const value = text.trim().toLowerCase().replace(/[,_\s]/g, "");
  const percent = /^(\d+)%$/.exec(value);
  if (percent) return { kind: "percent", percent: Number(percent[1]) };
  const size = /^(\d+(?:\.\d+)?)(k|m)?$/.exec(value);
  if (!size) return undefined;
  const scale = size[2] === "m" ? 1_000_000 : size[2] === "k" ? 1000 : 1;
  return { kind: "window", tokens: Math.round(Number(size[1]) * scale) };
}

export function sameAutoCompact(a: AutoCompactSetting, b: AutoCompactSetting): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
