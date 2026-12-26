import config from "../../vitest.config.js";
import { resolve } from "node:path";

// Published fixture commands must use the same argument and filesystem identities.
export default {
  ...config,
  root: import.meta.dirname,
  resolve: {
    ...config.resolve,
    alias: {
      ...Object.fromEntries(Object.entries(config.resolve?.alias ?? {}).filter(([name]) => !name.startsWith("@poe-code/safe-fs"))),
      "@poe-code/pdf-ast": resolve(import.meta.dirname, "../pdf-ast/src/index.ts"),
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
