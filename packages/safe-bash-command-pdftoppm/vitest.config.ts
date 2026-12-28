import config from "../../vitest.config.js";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Published fixture commands must use the same argument and filesystem identities.
export default {
  ...config,
  root: import.meta.dirname,
  resolve: {
    ...config.resolve,
    alias: {
      ...Object.fromEntries(Object.entries(config.resolve?.alias ?? {}).filter(([name]) => !name.startsWith("@poe-code/safe-fs"))),
      "@poe-code/pdf-ast": resolve(import.meta.dirname, "../pdf-ast/src/index.ts"),
      // The aliased AST source needs its CJK font data from this test installation.
      "@poe-code/document-fonts/cjk-blocks": fileURLToPath(import.meta.resolve("@poe-code/document-fonts/cjk-blocks")),
    },
    dedupe: ["safe-bash-contracts", "@poe-code/safe-fs", "@poe-code/pdf-ast"]
  },
  test: {
    ...config.test,
    include: ["src/**/*.test.ts"],
    setupFiles: ["../../tests/setup.ts"],
    server: { deps: { inline: ["safe-bash-command-pdftotext", "safe-bash-command-qpdf"] } }
  }
};
