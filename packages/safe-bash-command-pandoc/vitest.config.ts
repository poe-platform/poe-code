import { mergeConfig } from "vitest/config";
import workspace from "../../vitest.config.js";

export default mergeConfig(workspace, {
  test: { server: { deps: { inline: ["safe-bash-docx-engine", "@poe-code/terminal-text", "@poe-code/compression"] } } }
});
