export default function (pi) {
  pi.registerCommand("radian-navigate", {
    description: "Switch the session branch (Radian internal use)",
    async handler(args, ctx) {
      let result;
      try {
        const { targetId, summarize, instructions } = JSON.parse(args);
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
      // In RPC mode pi acknowledges prompt even if an extension command fails.
      ctx.ui.setStatus("radian-bridge", JSON.stringify(result));
      ctx.ui.setStatus("radian-bridge", undefined);
    },
  });
}
