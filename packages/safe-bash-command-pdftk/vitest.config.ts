import { mergeConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import workspace from "../../vitest.config.js";

export default mergeConfig(workspace, {
  resolve: {
    alias: {
      // Source-mocking tests need the AST's font data from this installation.
      "@poe-code/document-fonts/cjk-blocks": fileURLToPath(import.meta.resolve("@poe-code/document-fonts/cjk-blocks"))
    }
  },
  test: { server: { deps: { inline: ["@poe-code/pdf-ast"] } } }
});
