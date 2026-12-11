import { mergeConfig } from "vitest/config";
import workspace from "../../vitest.config.js";

export default mergeConfig(workspace, {
  test: { server: { deps: { inline: ["@poe-code/spreadsheet-ast", "@poe-code/spreadsheet-engine", "@poe-code/office-package", "@poe-code/spreadsheet-format-ods", "@poe-code/spreadsheet-format-csv"] } } }
});
