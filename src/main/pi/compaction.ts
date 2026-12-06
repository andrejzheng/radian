import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { lockSync } from "proper-lockfile";
import { AUTO_COMPACT_PERCENT_RANGE, AUTO_COMPACT_WINDOW_RANGE, type AutoCompactSetting } from "../../shared/contracts";
import type { PiModel } from "../../shared/pi";

export const PI_DEFAULT_RESERVE_TOKENS = 16_384;
export const MIN_AUTO_COMPACT_AT = 50_000;

export type CompactionModel = Pick<PiModel, "provider" | "id" | "contextWindow">;

interface TokenSettings extends Record<string, unknown> {
  reserveTokens?: number;
  keepRecentTokens?: number;
}

interface PiSettings extends Record<string, unknown> {
  compaction?: TokenSettings & { modelOverrides?: Record<string, TokenSettings> };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function inRange(value: unknown, { min, max }: { min: number; max: number }): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

export function parseAutoCompactSetting(input: unknown): AutoCompactSetting {
  if (isPlainObject(input) && Object.hasOwn(input, "kind")) {
    const keys = Reflect.ownKeys(input);
    const { kind, tokens, percent } = input;
    if (kind === "auto" && keys.length === 1) return { kind };
    if (kind === "window" && keys.length === 2 && Object.hasOwn(input, "tokens") && inRange(tokens, AUTO_COMPACT_WINDOW_RANGE))
      return { kind, tokens };
    if (kind === "percent" && keys.length === 2 && Object.hasOwn(input, "percent") && inRange(percent, AUTO_COMPACT_PERCENT_RANGE))
      return { kind, percent };
  }
  const { min: minWindow, max: maxWindow } = AUTO_COMPACT_WINDOW_RANGE;
  const { min: minPercent, max: maxPercent } = AUTO_COMPACT_PERCENT_RANGE;
  throw new Error(`Invalid auto-compact setting. Choose auto, a whole window size (${minWindow}–${maxWindow} tokens), or a whole percent (${minPercent}–${maxPercent}).`);
}

function invalidPiSettings(field: string, expected: string): Error {
  return new Error(`Fix pi's settings.json: ${field} must be ${expected}.`);
}

function validateTokens(settings: Record<string, unknown>, path: string): void {
  for (const field of ["reserveTokens", "keepRecentTokens"]) {
    const value = settings[field];
    if (Object.hasOwn(settings, field) && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0))
      throw invalidPiSettings(`${path}.${field}`, "a non-negative safe integer");
  }
}

function parsePiSettings(input: unknown): PiSettings {
  if (!isPlainObject(input)) throw invalidPiSettings("the root", "an object");
  if (!Object.hasOwn(input, "compaction")) return input as PiSettings;
  const { compaction } = input;
  if (!isPlainObject(compaction)) throw invalidPiSettings("compaction", "an object");
  validateTokens(compaction, "compaction");
  if (Object.hasOwn(compaction, "modelOverrides")) {
    const { modelOverrides } = compaction;
    if (!isPlainObject(modelOverrides)) throw invalidPiSettings("compaction.modelOverrides", "an object");
    for (const [key, entry] of Object.entries(modelOverrides)) {
      const path = `compaction.modelOverrides[${JSON.stringify(key)}]`;
      if (!isPlainObject(entry)) throw invalidPiSettings(path, "an object");
      validateTokens(entry, path);
    }
  }
  return input as PiSettings;
}

export function applyAutoCompact(
  piSettings: unknown,
  models: readonly CompactionModel[],
  setting: AutoCompactSetting,
  owned: Readonly<Record<string, number>>,
): { settings: PiSettings; owned: Record<string, number>; changed: boolean } {
  const original = parsePiSettings(piSettings);
  const compaction = { ...original.compaction };
  const overrides = { ...compaction.modelOverrides };
  let removed = false;
  for (const [key, reserve] of Object.entries(owned)) {
    if (!Object.hasOwn(overrides, key) || overrides[key].reserveTokens !== reserve) continue;
    const { reserveTokens: _, ...entry } = overrides[key];
    if (Object.keys(entry).length) overrides[key] = entry;
    else delete overrides[key];
    removed = true;
  }

  const nextOwned: Record<string, number> = {};
  if (setting.kind !== "auto") {
    const base = compaction.reserveTokens ?? PI_DEFAULT_RESERVE_TOKENS;
    for (const { provider, id, contextWindow } of models) {
      if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) continue;
      const key = `${provider}/${id}`;
      const entry = overrides[key];
      if (entry?.reserveTokens !== undefined) continue;
      const target = setting.kind === "window"
        ? Math.min(setting.tokens, contextWindow) - base
        : Math.min(Math.floor(contextWindow * setting.percent / 100), contextWindow - base);
      const reserveTokens = contextWindow - Math.max(target, MIN_AUTO_COMPACT_AT);
      if (reserveTokens <= base) continue;
      overrides[key] = { ...entry, reserveTokens };
      nextOwned[key] = reserveTokens;
    }
  }

  if (!removed && Object.keys(nextOwned).length === 0) return { settings: original, owned: nextOwned, changed: false };
  if (Object.keys(overrides).length) compaction.modelOverrides = overrides;
  else delete compaction.modelOverrides;
  const settings = { ...original };
  if (Object.keys(compaction).length) settings.compaction = compaction;
  else delete settings.compaction;
  return { settings, owned: nextOwned, changed: !isDeepStrictEqual(settings, original) };
}

export function effectiveAutoCompactAt(piSettings: unknown, { provider, id, contextWindow }: CompactionModel): number | undefined {
  const { compaction } = parsePiSettings(piSettings);
  if (compaction?.enabled === false) return undefined;
  const reserve = compaction?.modelOverrides?.[`${provider}/${id}`]?.reserveTokens
    ?? compaction?.reserveTokens ?? PI_DEFAULT_RESERVE_TOKENS;
  return contextWindow - reserve;
}

function readSettingsText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function parseSettingsText(text: string | undefined): unknown {
  if (text === undefined) return {};
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw invalidPiSettings("the file", "valid JSON");
  }
}

export function readPiSettings(file: string): unknown {
  let release: () => void;
  try {
    release = lockSync(file, { realpath: false });
  } catch (error) {
    // A missing agent directory has no settings file or lock yet.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    return parseSettingsText(readSettingsText(file));
  } finally {
    release();
  }
}

/** A failed write must not leave pi's settings truncated, so write aside and rename over. */
/**
 * Atomically replaces pi's settings text. A symlinked settings file (dotfiles) stays a link: the
 * file it points to is replaced, keeping its permissions.
 */
export function replaceFile(file: string, text: string): void {
  const target = existsSync(file) ? realpathSync(file) : file;
  const temporary = `${target}.${process.pid}.radian.tmp`;
  try {
    writeFileSync(temporary, text);
    if (existsSync(target)) chmodSync(temporary, statSync(target).mode & 0o7777);
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function writePiAutoCompact(
  file: string,
  models: readonly CompactionModel[],
  setting: AutoCompactSetting,
  owned: Readonly<Record<string, number>>,
  saveOwnership: (nextOwned: Record<string, number>) => void,
): boolean {
  mkdirSync(dirname(file), { recursive: true });
  const release = lockSync(file, { realpath: false });
  try {
    const previous = readSettingsText(file);
    const next = applyAutoCompact(parseSettingsText(previous), models, setting, owned);
    if (next.changed) replaceFile(file, JSON.stringify(next.settings, null, 2));
    try {
      saveOwnership(next.owned);
    } catch (error) {
      // Keep pi's values and their ownership in agreement if Radian could not save its settings.
      if (next.changed) {
        if (previous === undefined) unlinkSync(file);
        else replaceFile(file, previous);
      }
      throw error;
    }
    return next.changed;
  } finally {
    release();
  }
}
