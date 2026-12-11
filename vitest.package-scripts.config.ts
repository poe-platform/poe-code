import assert from "node:assert/strict";
import fs from "node:fs";
import { defineConfig } from "vitest/config";
import unitConfig from "./vitest.config.js";
import { packageScriptTests } from "./scripts/workspace-test-ownership.mjs";

assert.ok(process.env.npm_package_json, "Run package script tests through npm");
const manifest = JSON.parse(fs.readFileSync(process.env.npm_package_json, "utf8"));
const include = packageScriptTests(manifest);
const dependencies = new Set(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies }));
assert.ok(include.length, "Run package script tests through the owning package's posttest:unit");

export default defineConfig({
  ...unitConfig,
  root: import.meta.dirname,
  plugins: [...(unitConfig.plugins ?? []), {
    name: "package-script-dependencies",
    enforce: "pre",
    resolveId(id, importer) {
      if (!importer?.startsWith(import.meta.dirname + "/scripts/") && !importer?.startsWith(import.meta.dirname + "/tests/")) return;
      const name = id.split("/").slice(0, id.startsWith("@") ? 2 : 1).join("/");
      if (dependencies.has(name)) return this.resolve(id, process.env.npm_package_json, { skipSelf: true });
    }
  }],
  test: {
    ...unitConfig.test,
    include,
    exclude: ["**/node_modules/**", "**/dist/**"],
    setupFiles: []
  }
});
