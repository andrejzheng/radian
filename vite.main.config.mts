import { builtinModules } from "node:module";
import { defineConfig } from "vite";

export default defineConfig({
  define: {
    RADIAN_RELEASE_BUILD: JSON.stringify(process.env.RADIAN_RELEASE === "1"),
  },
  build: {
    rollupOptions: {
      external: [
        ...builtinModules,
        ...builtinModules.map((module) => `node:${module}`),
        "node-pty",
      ],
    },
  },
});
