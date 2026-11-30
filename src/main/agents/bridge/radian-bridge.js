function report(ctx, requestId, result) {
  // In RPC mode pi acknowledges prompt even if an extension command fails.
  ctx.ui.setStatus("radian-bridge", JSON.stringify({ requestId, ...result }));
  ctx.ui.setStatus("radian-bridge", undefined);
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
