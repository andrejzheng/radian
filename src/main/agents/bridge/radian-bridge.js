import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const PACKAGE_RESOURCE_TYPES = [
  ["extensions", "extension"], ["skills", "skill"], ["prompts", "prompt"], ["themes", "theme"],
];
const PACKAGE_MANAGER_UNAVAILABLE = "This version of pi does not expose its package manager. Update pi to manage packages.";

function report(ctx, requestId, result) {
  // In RPC mode pi acknowledges prompt even if an extension command fails.
  ctx.ui.setStatus("radian-bridge", JSON.stringify({ requestId, ...result }));
  ctx.ui.setStatus("radian-bridge", undefined);
}

async function packageManifest(installedPath) {
  if (!installedPath) return {};
  try {
    const manifest = JSON.parse((await readFile(join(installedPath, "package.json"), "utf8")).replace(/^\uFEFF/, ""));
    return {
      name: typeof manifest?.name === "string" ? manifest.name : undefined,
      version: typeof manifest?.version === "string" ? manifest.version : undefined,
      description: typeof manifest?.description === "string" ? manifest.description : undefined,
    };
  } catch {
    return {};
  }
}

async function listPackages(manager, settings) {
  const resolved = await manager.resolve(async () => "skip");
  const local = [];
  const resourcesBySource = new Map();
  for (const [field, type] of PACKAGE_RESOURCE_TYPES) {
    for (const { path, enabled, metadata } of resolved[field]) {
      if (metadata.scope !== "user") continue;
      const resource = { type, path, enabled };
      if (metadata.origin === "top-level") local.push(resource);
      if (metadata.origin === "package") {
        const resources = resourcesBySource.get(metadata.source) ?? [];
        resources.push(resource);
        resourcesBySource.set(metadata.source, resources);
      }
    }
  }
  const failures = new Map((resolved.installFailures ?? [])
    .filter(({ scope }) => scope === "user")
    .map(({ source, message }) => [source, { source, message }]));
  const packages = await Promise.all(manager.listConfiguredPackages()
    .filter(({ scope }) => scope === "user")
    .map(async ({ source, installedPath }) => {
      if (!installedPath && !failures.has(source)) {
        failures.set(source, { source, message: "Not installed. pi installs it the next time a session starts." });
      }
      const entry = settings.packages?.find((entry) => (typeof entry === "string" ? entry : entry?.source) === source);
      const partial = !!entry && typeof entry === "object" &&
        !PACKAGE_RESOURCE_TYPES.every(([field]) => Array.isArray(entry[field]) && entry[field].length === 0);
      const resources = installedPath ? resourcesBySource.get(source) ?? [] : [];
      // pi loads a single-file package directly and ignores its resource filters.
      const singleFile = !!installedPath && await stat(installedPath).then((s) => s.isFile(), () => false);
      return {
        source, installedPath, ...(singleFile ? {} : await packageManifest(installedPath)),
        enabled: resources.some(({ enabled }) => enabled), partial, resources, toggleable: !singleFile,
      };
    }));
  return { packages, local, installFailures: [...failures.values()] };
}

async function packageManager() {
  const { SettingsManager, DefaultPackageManager, getAgentDir } =
    await import("@earendil-works/pi-coding-agent").catch(() => ({}));
  if (typeof SettingsManager?.create !== "function" ||
      typeof DefaultPackageManager !== "function" || typeof getAgentDir !== "function")
    throw new Error(PACKAGE_MANAGER_UNAVAILABLE);
  const cwd = process.cwd();
  const agentDir = getAgentDir();
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  if (typeof settingsManager?.getGlobalSettings !== "function") throw new Error(PACKAGE_MANAGER_UNAVAILABLE);
  return { manager: new DefaultPackageManager({ cwd, agentDir, settingsManager }), settingsManager };
}

/**
 * pi's own check, as its terminal app runs it at startup: npm and git packages, skipping local paths
 * and pinned versions. For npm packages it also names the version an update installs, when pi's
 * package manager can say.
 */
async function listPackageUpdates(manager, online) {
  if (typeof manager.checkForAvailableUpdates !== "function") throw new Error(PACKAGE_MANAGER_UNAVAILABLE);
  // This pi started offline so its startup installs nothing; only the check itself goes online.
  const offline = process.env.PI_OFFLINE;
  if (online) delete process.env.PI_OFFLINE;
  try {
    return await checkPackageUpdates(manager);
  } finally {
    if (offline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = offline;
  }
}

async function checkPackageUpdates(manager) {
  const updates = (await manager.checkForAvailableUpdates()).filter(({ scope }) => scope === "user");
  return Promise.all(updates.map(async ({ source, type }) => {
    let latest;
    if (type === "npm" && typeof manager.parseSource === "function" && typeof manager.getLatestNpmVersion === "function") {
      try {
        const parsed = manager.parseSource(source);
        latest = await manager.getLatestNpmVersion(parsed.version ? parsed.spec : parsed.name, parsed.range);
      } catch {
        // The update is still there; only its version is unknown.
      }
    }
    return { source, ...(typeof latest === "string" ? { latest } : {}) };
  }));
}

export default function (pi) {
  pi.registerCommand("radian-navigate", {
    description: "Switch the session branch (Radian internal use)",
    async handler(args, ctx) {
      let requestId;
      let result;
      try {
        const input = JSON.parse(args);
        requestId = input?.requestId;
        const { targetId, summarize, instructions } = input;
        if (typeof targetId !== "string" || !targetId.trim())
          throw new Error("A target entry ID is required");
        if (summarize !== undefined && typeof summarize !== "boolean")
          throw new Error("summarize must be a boolean");
        if (instructions !== undefined && typeof instructions !== "string")
          throw new Error("instructions must be a string");
        const { cancelled } = await ctx.navigateTree(targetId, {
          summarize,
          customInstructions: instructions?.trim() ? instructions : undefined,
        });
        result = { status: cancelled ? "cancelled" : "ok" };
      } catch (error) {
        result = { status: "error", message: error instanceof Error ? error.message : String(error) };
      }
      report(ctx, requestId, result);
    },
  });

  pi.registerCommand("radian-providers", {
    description: "List login providers (Radian internal use)",
    async handler(requestId, ctx) {
      const registry = ctx.modelRegistry;
      if (!["getAll", "getRegisteredProviderIds", "getProvider", "getProviderDisplayName", "getProviderAuthStatus"]
        .every((name) => typeof registry?.[name] === "function")) {
        report(ctx, requestId, { status: "error", message: "This version of pi does not expose the login provider registry. Update pi to list login providers." });
        return;
      }
      try {
        // The public registry can only discover providers from models and extension registrations.
        // Other providers, such as a custom Radius gateway with an empty catalog, can be entered by ID.
        const ids = new Set([...registry.getAll().map(({ provider }) => provider), ...registry.getRegisteredProviderIds()]);
        const providers = [];
        for (const id of ids) {
          // `pi auth login` does not load extensions, so it cannot sign in where an extension supplies the login.
          if (registry.getRegisteredNativeProvider?.(id) || registry.getRegisteredProviderConfig?.(id)?.oauth) continue;
          const auth = registry.getProvider(id)?.auth;
          const methods = [];
          if (auth?.oauth) methods.push("account");
          if (auth?.apiKey?.login) methods.push("apiKey");
          if (methods.length === 0) continue;
          const { configured, source } = registry.getProviderAuthStatus(id);
          providers.push({ id, name: registry.getProviderDisplayName(id), methods, configured, source });
        }
        providers.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        report(ctx, requestId, { status: "ok", providers });
      } catch (error) {
        report(ctx, requestId, { status: "error", message: error instanceof Error ? error.message : String(error) });
      }
    },
  });

  pi.registerCommand("radian-packages", {
    description: "List user packages (Radian internal use)",
    async handler(requestId, ctx) {
      try {
        const { manager, settingsManager } = await packageManager();
        if (typeof manager.resolve !== "function" || typeof manager.listConfiguredPackages !== "function")
          throw new Error(PACKAGE_MANAGER_UNAVAILABLE);
        const listing = await listPackages(manager, settingsManager.getGlobalSettings());
        report(ctx, requestId, { status: "ok", listing });
      } catch (error) {
        report(ctx, requestId, { status: "error", message: error instanceof Error ? error.message : String(error) });
      }
    },
  });

  pi.registerCommand("radian-package-updates", {
    description: "List user packages with updates (Radian internal use)",
    async handler(args, ctx) {
      let requestId;
      try {
        const input = JSON.parse(args);
        requestId = input?.requestId;
        if (typeof input?.online !== "boolean") throw new Error("online must be a boolean");
        const { manager } = await packageManager();
        report(ctx, requestId, { status: "ok", updates: await listPackageUpdates(manager, input.online) });
      } catch (error) {
        report(ctx, requestId, { status: "error", message: error instanceof Error ? error.message : String(error) });
      }
    },
  });

  pi.registerCommand("radian-refresh-models", {
    description: "Refresh the model catalog after login (Radian internal use)",
    async handler(requestId, ctx) {
      const registry = ctx.modelRegistry;
      if (typeof registry?.refresh !== "function") {
        report(ctx, requestId, { status: "error", message: "This version of pi does not support refreshing the model registry." });
        return;
      }
      try {
        // The login command has already fetched the catalog. Reload its cache and credentials from disk.
        const result = await registry.refresh({ allowNetwork: false, signal: AbortSignal.timeout(15_000) });
        if (result?.aborted || result?.errors?.size) throw new Error("pi could not refresh the complete model catalog.");
        report(ctx, requestId, { status: "ok" });
      } catch {
        report(ctx, requestId, { status: "error", message: "pi could not refresh the model registry." });
      }
    },
  });
}
