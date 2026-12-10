import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import unitConfig from "../../vitest.config.js";

export default defineConfig({
  ...unitConfig,
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: {
    ...unitConfig.test,
    include: ["packages/safe-bash/tests/filesystem-consumers/**/*.spec.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    server: { deps: { inline: ["@poe-code/safe-fs"] } }
  }
});
