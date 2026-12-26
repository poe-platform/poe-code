import path from "node:path";
import { mergeConfig } from "vitest/config";
import workspace from "../../vitest.config.js";

// Keep dependencies at their published pins, including XLSX callbacks into this engine.
export default mergeConfig({
  ...workspace,
  resolve: { alias: [
    { find: /^@poe-code\/spreadsheet-engine\/(.+)$/, replacement: path.resolve(import.meta.dirname, "src/$1.ts") },
    { find: "@poe-code/spreadsheet-engine", replacement: path.resolve(import.meta.dirname, "src/index.ts") }
  ] }
}, {
  test: { server: { deps: { inline: ["@poe-code/xlsx-ast", "@poe-code/spreadsheet-format-html", "@poe-code/spreadsheet-format-ods"] } } }
});
