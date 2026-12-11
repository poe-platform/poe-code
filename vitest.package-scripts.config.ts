import assert from "node:assert/strict";
import fs from "node:fs";
import { defineConfig } from "vitest/config";
import unitConfig from "./vitest.config.js";
import { packageScriptTests } from "./scripts/workspace-test-ownership.mjs";

assert.ok(process.env.npm_package_json, "Run package script tests through npm");
const manifest = JSON.parse(fs.readFileSync(process.env.npm_package_json, "utf8"));
const include = packageScriptTests(manifest);
assert.ok(include.length, "Run package script tests through the owning package's posttest:unit");

export default defineConfig({
  ...unitConfig,
  root: import.meta.dirname,
  test: {
    ...unitConfig.test,
    include,
    exclude: ["**/node_modules/**", "**/dist/**"],
    setupFiles: []
  }
});
