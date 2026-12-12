import { mergeConfig } from "vitest/config";
import workspace from "../../vitest.config.js";

export default mergeConfig(workspace, {
  test: { server: { deps: { inline: ["@poe-code/pdf-ast"] } } }
});
