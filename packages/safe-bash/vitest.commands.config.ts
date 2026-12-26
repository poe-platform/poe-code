import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import unitConfig from "../../vitest.config.js";

export default defineConfig({
  ...unitConfig,
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: {
    ...unitConfig.test,
    setupFiles: [],
    // Published commands enforce active-time limits, so avoid competing cold starts.
    maxWorkers: 1,
    include: [
      "packages/safe-bash/tests/docx/tests/cross-format-cli.spec.ts",
      "packages/safe-bash/tests/graphviz-published-integration.spec.ts"
    ],
    exclude: ["**/node_modules/**", "**/dist/**"],
    server: { deps: { inline: ["safe-bash-command-docx", "safe-bash-docx-engine", "@poe-code/terminal-text"] } }
  }
});
