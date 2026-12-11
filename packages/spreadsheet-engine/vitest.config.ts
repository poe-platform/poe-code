import path from "node:path";
import { mergeConfig } from "vitest/config";
import workspace from "../../vitest.config.js";

// Keep dependencies at their published pins, including XLSX callbacks into this engine.
export default mergeConfig({
  ...workspace,
  resolve: { alias: Object.fromEntries(Object.entries(workspace.resolve!.alias!).filter(([, target]) =>
    typeof target === "string" && target.startsWith(path.resolve(import.meta.dirname, "src") + path.sep))) }
}, {
  test: { server: { deps: { inline: ["@poe-code/xlsx-ast"] } } }
});
