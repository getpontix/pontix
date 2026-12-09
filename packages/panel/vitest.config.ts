import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      /**
       * The panel-to-server contract test runs the CLI's reader from source, so
       * a stale or missing CLI build can neither break it nor make it check old
       * code. Type checking still goes through the built declarations, like
       * every other workspace import.
       */
      "@pontix/cli/dist/enabled.js": fileURLToPath(new URL("../cli/src/enabled.ts", import.meta.url)),
    },
  },
});
