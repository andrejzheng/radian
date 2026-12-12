import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { net } from "electron";
import { lockSync } from "proper-lockfile";
import { replaceFile } from "./compaction";
import { MARKET_PAGE_SIZE, type MarketPackage, type MarketPage } from "../../shared/contracts";

const RESOURCE_FIELDS = ["extensions", "skills", "prompts", "themes"];
const PACKAGE_COMMAND_TIMEOUT_MS = 5 * 60_000;
const MARKET_TIMEOUT_MS = 15_000;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

export function setPackageEnabled(file: string, source: string, enabled: boolean): void {
  const release = lockSync(file, { realpath: false });
  try {
    const settings = asRecord(JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")));
    if (!settings) throw new Error("pi's settings.json must contain an object.");
    const packages = settings.packages ?? [];
    if (!Array.isArray(packages)) throw new Error('"packages" in pi\'s settings.json must be an array.');
    const index = packages.findIndex((entry: unknown) => entry === source || asRecord(entry)?.source === source);
    if (index === -1) throw new Error(`Package "${source}" is not in pi's user settings.`);

    const entry: Record<string, unknown> = { ...asRecord(packages[index]), source };
    if (enabled) {
      for (const field of RESOURCE_FIELDS) delete entry[field];
      packages[index] = Object.keys(entry).length === 1 ? source : entry;
    } else {
      for (const field of RESOURCE_FIELDS) entry[field] = [];
      packages[index] = entry;
    }

    replaceFile(file, JSON.stringify(settings, null, 2));
  } finally {
    release();
  }
}

export function isValidNpmPackageName(name: string): boolean {
  return name.length <= 214 && !name.startsWith("-") && name !== "node_modules" && name !== "favicon.ico" &&
    /^(?:@[a-z0-9-][a-z0-9._-]*\/)?[a-z0-9-][a-z0-9._-]*$/.test(name);
}

/**
 * Runs `pi install` / `pi remove` / `pi update` from pi's agent directory (the folder of
 * `settingsFile`): relative local sources in user settings are relative to it, and pi resolves a
 * source argument from the working directory, so anywhere else it could match a different package.
 * There is no project there, so `pi update` without a source updates the user's packages only.
 */
export async function runPiPackageCommand(
  loadRuntime: () => Promise<{ path: string; env: NodeJS.ProcessEnv }>,
  settingsFile: string,
  command: "install" | "remove" | "update",
  value?: string,
): Promise<void> {
  // pi treats a leading dash as an option, including --help which exits successfully.
  if (command !== "install" && value?.startsWith("-")) throw new Error("Package source cannot start with a dash.");
  if (command !== "update" && !value) throw new Error(`pi ${command} needs a package.`);
  const args = command === "install" ? ["install", `npm:${value}`]
    : command === "remove" ? ["remove", value!]
    // `--extension` keeps a source from being read as pi's own `self` or `pi` target.
    // `--no-approve` leaves out project packages, should pi's agent directory be a trusted project.
    : [...(value ? ["update", "--extension", value] : ["update", "--extensions"]), "--no-approve"];
  const { path, env } = await loadRuntime();
  await execPi(path, args, { cwd: dirname(settingsFile), env }, `pi ${command}`);
}

/** Runs one pi command to completion; a failure carries the end of pi's output, which explains it. */
export function execPi(
  path: string,
  args: string[],
  { cwd, env, timeout = PACKAGE_COMMAND_TIMEOUT_MS }: { cwd: string; env: NodeJS.ProcessEnv; timeout?: number },
  label: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = execFile(path, args, {
      cwd, env, timeout, maxBuffer: 10 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (!error) {
        resolve();
        return;
      }
      const output = [stdout, stderr].filter(Boolean).join("\n").trimEnd().slice(-2_000);
      const detail = error.code ?? (error.killed && error.signal === "SIGTERM" ? "timed out" : error.signal);
      reject(new Error(`${label} failed${detail == null ? "" : ` (${detail})`}.${output ? `\n${output}` : ""}`));
    });
    child.stdin?.end();
  });
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value === "string" && value.startsWith("https://") && URL.canParse(value)) return value;
}

function marketPackage(input: unknown): MarketPackage | undefined {
  const result = asRecord(input);
  const pkg = asRecord(result?.package);
  if (!pkg) return;
  const { name, version, description } = pkg;
  if (typeof name !== "string" || !isValidNpmPackageName(name) || typeof version !== "string" || !version.trim()) return;
  const updated = [result?.updated, pkg.date].find((date): date is string =>
    typeof date === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date) && Number.isFinite(Date.parse(date)));
  if (!updated) return;
  const publisher = asRecord(pkg.publisher)?.username;
  const monthlyDownloads = asRecord(result?.downloads)?.monthly;
  const links = asRecord(pkg.links);
  const npmUrl = httpsUrl(links?.npm) ?? `https://www.npmjs.com/package/${name}`;
  const repository = links?.repository;
  const repositoryUrl = typeof repository === "string"
    ? httpsUrl(repository.replace(/^git\+/, "").replace(/\.git$/, ""))
    : undefined;
  return {
    name, version, updated, npmUrl,
    ...(typeof description === "string" ? { description } : {}),
    ...(typeof publisher === "string" ? { publisher } : {}),
    ...(typeof monthlyDownloads === "number" && Number.isSafeInteger(monthlyDownloads) && monthlyDownloads >= 0
      ? { monthlyDownloads } : {}),
    ...(repositoryUrl ? { repositoryUrl } : {}),
  };
}

export async function searchMarket(
  { query, from }: { query: string; from: number },
  fetch: typeof net.fetch,
): Promise<MarketPage> {
  const text = encodeURIComponent(`keywords:pi-package ${query.trim()}`);
  const response = await fetch(`https://registry.npmjs.org/-/v1/search?text=${text}&size=${MARKET_PAGE_SIZE}&from=${from}`, {
    signal: AbortSignal.timeout(MARKET_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`npm package search failed (HTTP ${response.status}).`);
  const data = asRecord(await response.json());
  const total = data?.total;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data?.objects))
    throw new Error("npm returned an invalid package search response.");
  const items = data.objects.map(marketPackage).filter((item): item is MarketPackage => item !== undefined);
  return { total, items, next: from + data.objects.length };
}
