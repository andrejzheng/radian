import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { MakerDMG } from "@electron-forge/maker-dmg";
import { MakerZIP } from "@electron-forge/maker-zip";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import type { ForgeConfig } from "@electron-forge/shared-types";
import { notarize } from "./scripts/notarize";

// `pnpm release` signs with the Developer ID certificate in the login keychain and notarizes
// with credentials saved by `xcrun notarytool store-credentials radian-notary` (see scripts/notarize.ts).
// Local `pnpm package` / `pnpm make` builds stay ad-hoc signed and need neither.
const release = process.env.RADIAN_RELEASE === "1";

const config: ForgeConfig = {
  packagerConfig: {
    appBundleId: "io.github.andrejzheng.radian",
    appCategoryType: "public.app-category.developer-tools",
    icon: join(__dirname, "assets/icon"),
    // node-pty launches its macOS spawn-helper by filesystem path, alongside the native addon.
    asar: { unpackDir: "node_modules/node-pty" },
    extraResource: [join(__dirname, "src/main/agents/bridge/radian-bridge.js")],
    // Forge's Vite plugin only copies .vite by default. Native rebuild also needs node-pty's headers.
    ignore: (file) => !!file && file !== "/package.json" && file !== "/node_modules" &&
      !["/.vite", "/node_modules/node-pty", "/node_modules/node-addon-api"]
        .some((directory) => file === directory || file.startsWith(`${directory}/`)),
    ...(release ? { osxSign: {} } : {}),
  },
  rebuildConfig: {},
  hooks: {
    postMake: async (_config, results) => {
      if (!release) return results;
      // The app inside is already signed, notarized and stapled; the disk image needs the same.
      for (const dmg of results.flatMap((result) => result.artifacts).filter((path) => path.endsWith(".dmg"))) {
        execFileSync("codesign", ["--sign", "Developer ID Application", "--timestamp", dmg], { stdio: "inherit" });
        await notarize(dmg);
        execFileSync("xcrun", ["stapler", "staple", dmg], { stdio: "inherit" });
      }
      return results;
    },
    postPackage: async (_config, result) => {
      if (result.platform !== "darwin") return;
      if (release) {
        // Notarize and staple before the makers zip the app, so the update zip carries the ticket too.
        for (const output of result.outputPaths) {
          const bundle = join(output, "Radian.app");
          const archive = join(output, "Radian-notarize.zip");
          execFileSync("ditto", ["-c", "-k", "--keepParent", bundle, archive]);
          try {
            await notarize(archive);
          } finally {
            rmSync(archive, { force: true });
          }
          execFileSync("xcrun", ["stapler", "staple", bundle], { stdio: "inherit" });
        }
        return;
      }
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
  makers: [
    // The zip is what the auto-updater downloads; the DMG is what people install from.
    new MakerZIP({}, ["darwin"]),
    new MakerDMG({ format: "ULFO", icon: join(__dirname, "assets/icon.icns") }, ["darwin"]),
  ],
  plugins: [
    new AutoUnpackNativesPlugin({}),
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
