import { mergeConfig } from "vitest/config";
import workspace from "../../vitest.config.js";

// Exercise the command with its published dependency closure, without root source aliases.
export default mergeConfig({ ...workspace, resolve: { alias: [] } }, {
  test: { isolate: false, server: { deps: { inline: ["@poe-code/spreadsheet-engine", "@poe-code/office-package", "@poe-code/spreadsheet-format-ods", "@poe-code/spreadsheet-format-csv"] } } }
});
