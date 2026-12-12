import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockSync } from "proper-lockfile";
import { describe, expect, it, vi } from "vitest";
import { MARKET_PAGE_SIZE } from "../../shared/contracts";
import { isValidNpmPackageName, runPiPackageCommand, searchMarket, setPackageEnabled } from "./packages";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile }));

const disabled = { extensions: [], skills: [], prompts: [], themes: [] };

function tempSettings(settings: object, cleanup: (fn: () => void) => void): string {
  const dir = mkdtempSync(join(tmpdir(), "radian-package-settings-"));
  cleanup(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "settings.json");
  writeFileSync(file, JSON.stringify(settings, null, 2));
  return file;
}

describe("pi package settings", () => {
  it("writes through a symlinked settings file and keeps its permissions", ({ onTestFinished }) => {
    const target = tempSettings({ packages: ["npm:tool"] }, onTestFinished);
    chmodSync(target, 0o600);
    const link = join(mkdtempSync(join(tmpdir(), "radian-package-link-")), "settings.json");
    onTestFinished(() => rmSync(join(link, ".."), { recursive: true, force: true }));
    symlinkSync(target, link);
    setPackageEnabled(link, "npm:tool", false);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, "utf8")).packages).toStrictEqual([{ source: "npm:tool", ...disabled }]);
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it("converts a string to a disabled package and back, matching the exact source", ({ onTestFinished }) => {
    const original = { packages: ["npm:tool@2", "npm:tool"], theme: "dark" };
    const file = tempSettings(original, onTestFinished);
    setPackageEnabled(file, "npm:tool", false);
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify({
      ...original, packages: ["npm:tool@2", { source: "npm:tool", ...disabled }],
    }, null, 2));
    setPackageEnabled(file, "npm:tool", true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toStrictEqual(original);
  });

  it("keeps unknown object fields and clears only the resource filters when enabling", ({ onTestFinished }) => {
    const entry = { source: "./local", autoload: false, extra: { keep: true } };
    const original = { packages: [{ ...entry, skills: ["+my-skill"] }, "npm:other"], compaction: { enabled: true } };
    const file = tempSettings(original, onTestFinished);
    setPackageEnabled(file, entry.source, false);
    expect(JSON.parse(readFileSync(file, "utf8"))).toStrictEqual({
      ...original, packages: [{ ...entry, ...disabled }, "npm:other"],
    });
    setPackageEnabled(file, entry.source, true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toStrictEqual({ ...original, packages: [entry, "npm:other"] });
  });

  it("refuses an unknown source and releases the same settings lock used by pi", ({ onTestFinished }) => {
    const file = tempSettings({ packages: ["npm:tool@2"] }, onTestFinished);
    const original = readFileSync(file, "utf8");
    expect(() => setPackageEnabled(file, "npm:tool", false)).toThrow("not in pi's user settings");
    const release = lockSync(file, { realpath: false });
    try {
      expect(() => setPackageEnabled(file, "npm:tool@2", false)).toThrow(/lock/i);
    } finally {
      release();
    }
    expect(readFileSync(file, "utf8")).toBe(original);
  });
});

describe("npm package names", () => {
  it.each(["tool", "pi_tool.v2-next", "@pi-scope/tool", "a".repeat(214)])("accepts %s", (name) => {
    expect(isValidNpmPackageName(name)).toBe(true);
  });

  it.each([
    "", "PI", "Pi-tool", ".tool", "_tool", "-tool", "@scope/.tool", "@_scope/tool", "@scope", "@/tool", "a/b",
    "pkg@latest", "@scope/pkg@2", " tool", "tool\n", "n%20ame", "foo!bar", "node_modules", "favicon.ico", "a".repeat(215),
  ])("rejects %j", (name) => {
    expect(isValidNpmPackageName(name)).toBe(false);
  });
});

describe("pi package commands", () => {
  const path = "/fake/pi";
  const env = { PATH: "/fake" };
  const loadRuntime = async () => ({ path, env });

  it.each([
    ["install", "@scope/tool", ["install", "npm:@scope/tool"]],
    ["remove", "./Some Package", ["remove", "./Some Package"]],
    ["update", "pi", ["update", "--extension", "pi", "--no-approve"]],
    ["update", undefined, ["update", "--extensions", "--no-approve"]],
  ] as const)("invokes %s %s with arguments and closes stdin", async (command, value, args) => {
    const end = vi.fn();
    execFile.mockImplementationOnce((_path, _args, _options, callback: (error: null) => void) => {
      queueMicrotask(() => callback(null));
      return { stdin: { end } };
    });
    await runPiPackageCommand(loadRuntime, "/agent/settings.json", command, value);
    expect(execFile).toHaveBeenLastCalledWith(path, args,
      expect.objectContaining({ cwd: "/agent", env, timeout: 300_000 }), expect.any(Function));
    expect(end).toHaveBeenCalledOnce();
  });

  it("reports the exit code and only the tail of both output streams", async () => {
    execFile.mockImplementationOnce((_path, _args, _options, callback: (error: Error, stdout: string, stderr: string) => void) => {
      const error = Object.assign(new Error("exit"), { code: 1 });
      queueMicrotask(() => callback(error, `discarded${"x".repeat(2_000)}\nstdout tail`, "stderr tail"));
      return { stdin: { end: vi.fn() } };
    });
    const result = await runPiPackageCommand(loadRuntime, "/agent/settings.json", "install", "tool").catch((error: Error) => error.message);
    expect(result).toMatch(/^pi install failed \(1\).\n/);
    expect(result).toMatch(/stdout tail\nstderr tail$/);
    expect(result).not.toContain("discarded");
  });
});

describe("npm package market", () => {
  it("encodes the query and normalizes registry entries, skipping malformed packages", async () => {
    const date = "2026-10-01T00:00:00.000Z";
    const updated = "2026-11-10T00:00:00.000Z";
    const fetch = vi.fn(async () => Response.json({
      total: 77,
      objects: [
        {
          updated, downloads: { monthly: 123 },
          package: {
            name: "tools", version: "1.2.3", date, description: "Useful tools", publisher: { username: "maintainer" },
            links: { npm: "https://www.npmjs.com/package/tools", repository: "git+https://github.com/pi/tools.git" },
          },
        },
        {
          updated: "invalid", downloads: { monthly: "123" },
          package: {
            name: "@pi/themes", version: "2.0.0", date, description: false, publisher: "invalid",
            links: { npm: "javascript:alert(1)", repository: "git+ssh://github.com/pi/themes.git" },
          },
        },
        null,
        { package: { name: "INVALID", version: "1", date } },
        { package: { name: "missing-version", date } },
        { package: { name: "missing-date", version: "1" } },
      ],
    }));
    await expect(searchMarket({ query: "  agent & 한국어  ", from: 50 }, fetch)).resolves.toStrictEqual({
      total: 77,
      // Skipped entries still count towards the next page.
      next: 56,
      items: [
        {
          name: "tools", version: "1.2.3", description: "Useful tools", publisher: "maintainer",
          updated, monthlyDownloads: 123, npmUrl: "https://www.npmjs.com/package/tools",
          repositoryUrl: "https://github.com/pi/tools",
        },
        { name: "@pi/themes", version: "2.0.0", updated: date, npmUrl: "https://www.npmjs.com/package/@pi/themes" },
      ],
    });
    const query = encodeURIComponent("keywords:pi-package agent & 한국어");
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://registry.npmjs.org/-/v1/search?text=${query}&size=${MARKET_PAGE_SIZE}&from=50`,
      { signal: expect.any(AbortSignal) },
    );
  });

  it("rejects HTTP errors and invalid page shapes", async () => {
    const input = { query: "", from: 0 };
    await expect(searchMarket(input, async () => new Response(null, { status: 503 }))).rejects.toThrow("HTTP 503");
    await expect(searchMarket(input, async () => Response.json({ total: 0, objects: {} }))).rejects.toThrow("invalid package search response");
  });
});
