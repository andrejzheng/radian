import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { MakerZIP } from "@electron-forge/maker-zip";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import type { ForgeConfig } from "@electron-forge/shared-types";

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    extraResource: [join(__dirname, "src/main/agents/bridge/radian-bridge.js")],
  },
  rebuildConfig: {},
  hooks: {
    postPackage: async (_config, result) => {
      if (result.platform !== "darwin") return;
      for (const output of result.outputPaths) {
        // Forge flips fuses before Packager rewrites the bundle. Seal the final local bundle.
        const bundle = join(output, "Radian.app");
        execFileSync("codesign", [
          "--force",
          "--deep",
          "--sign",
          "-",
          "--preserve-metadata=entitlements,requirements,flags,runtime",
          bundle,
        ]);
        execFileSync("codesign", ["--verify", "--deep", "--strict", bundle]);
      }
    },
  },
  makers: [new MakerZIP({}, ["darwin"])],
  plugins: [
    new VitePlugin({
      build: [
        { entry: "src/main/main.ts", config: "vite.main.config.mts", target: "main" },
        { entry: "src/preload/preload.ts", config: "vite.preload.config.mts", target: "preload" },
      ],
      renderer: [{ name: "main_window", config: "vite.renderer.config.mts" }],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
