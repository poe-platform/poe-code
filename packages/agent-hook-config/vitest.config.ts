import { defineConfig, mergeConfig } from "vitest/config";
import configuration from "../../vitest.config.js";

export default mergeConfig(configuration, defineConfig({
  test: {
    // Apply the in-memory filesystem mock inside the installed dependency too.
    server: { deps: { inline: ["@poe-code/agent-skill-config"] } }
  }
}));
