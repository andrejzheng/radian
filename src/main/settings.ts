import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { AutoCompactSetting } from "../shared/contracts";
import { parseAutoCompactSetting, writePiAutoCompact, type CompactionModel } from "./pi/compaction";

interface RadianSettings {
  autoCompact: AutoCompactSetting;
  /**
   * The reserveTokens Radian wrote, per pi settings file and then per model, so `auto` can remove
   * exactly those. Keyed by file because PI_CODING_AGENT_DIR can point Radian at another pi setup.
   */
  piReserveOverrides: Record<string, Record<string, number>>;
}

const isOwnedMap = (value: unknown): value is Record<string, number> =>
  !!value && typeof value === "object" && !Array.isArray(value) &&
  Object.values(value).every((reserve) => Number.isSafeInteger(reserve) && reserve >= 0);

export function readRadianSettings(file: string): RadianSettings {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { autoCompact: { kind: "auto" }, piReserveOverrides: {} };
    throw error;
  }
  try {
    const data = JSON.parse(text) as Partial<RadianSettings> | null;
    const overrides = data?.piReserveOverrides;
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides) || !Object.values(overrides).every(isOwnedMap))
      throw new Error("piReserveOverrides must map pi settings files to model keys and non-negative safe integers.");
    return { autoCompact: parseAutoCompactSetting(data.autoCompact), piReserveOverrides: overrides };
  } catch (error) {
    throw new Error(`Fix Radian's settings.json at ${file}. ${(error as Error).message}`, { cause: error });
  }
}

function writeRadianSettings(file: string, settings: RadianSettings): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

interface AutoCompactOptions {
  settingsFile: string;
  piSettingsFile: () => Promise<string>;
  models: () => Promise<readonly CompactionModel[]>;
  reloadSessions: () => void;
}

export class AutoCompactSettings {
  private latest?: { setting?: AutoCompactSetting };
  private applying?: Promise<null>;

  constructor(private readonly options: AutoCompactOptions) {}

  get(): AutoCompactSetting {
    return readRadianSettings(this.options.settingsFile).autoCompact;
  }

  apply(setting?: AutoCompactSetting): Promise<null> {
    // A refresh during a save uses the pending choice, even before it reaches disk.
    this.latest = { setting: setting ?? this.latest?.setting };
    return this.applying ??= Promise.resolve().then(() => this.applyLatest());
  }

  private async applyLatest(): Promise<null> {
    try {
      while (this.latest) {
        const request = this.latest;
        try {
          const saved = readRadianSettings(this.options.settingsFile);
          const setting = request.setting ?? saved.autoCompact;
          const piFile = await this.options.piSettingsFile();
          if (request !== this.latest) continue;
          const models = setting.kind === "auto" ? [] : await this.options.models();
          if (request !== this.latest) continue;
          const changed = writePiAutoCompact(piFile, models, setting, saved.piReserveOverrides[piFile] ?? {}, (owned) => {
            // Other pi setups keep their records, so returning to one can still remove its values.
            const { [piFile]: _, ...others } = saved.piReserveOverrides;
            const next = { autoCompact: setting, piReserveOverrides: Object.keys(owned).length ? { ...others, [piFile]: owned } : others };
            if (request.setting || !isDeepStrictEqual(saved, next)) writeRadianSettings(this.options.settingsFile, next);
          });
          if (changed) this.options.reloadSessions();
        } catch (error) {
          if (request === this.latest) throw error;
        }
        if (request === this.latest) break;
      }
      return null;
    } finally {
      this.latest = undefined;
      this.applying = undefined;
    }
  }
}
