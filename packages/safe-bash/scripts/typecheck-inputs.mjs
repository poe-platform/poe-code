import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { currentConsumerPaths, currentSourceConsumerGroups } from "../tests/plugins/qualified-current-release/consumers.mjs";
import { loadBoundaries } from "./integration-inputs.mjs";
import { readRegularInput } from "./typecheck-integration-inputs.mjs";
import { assertSafeOutputDirectory } from "../../../scripts/guard-package-dist.mjs";

export function parseTypecheckArguments(args) {
  const maximumCompilerTimeout = 3600000;
  const options = { build: false, consumersOnly: false, compilerTimeout: maximumCompilerTimeout, reportPath: undefined };
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    assert.ok(!seen.has(argument), `Duplicate typecheck option: ${argument}`);
    seen.add(argument);
    if (argument === "--build") options.build = true;
    else if (argument === "--consumers") options.consumersOnly = true;
    else {
      assert.ok(["--report", "--compiler-timeout"].includes(argument), `Unknown typecheck option: ${argument}`);
      const value = args[++index];
      assert.ok(value && !value.startsWith("--"), `Missing value for ${argument}`);
      if (argument === "--report") options.reportPath = resolve(value);
      else {
        const timeout = Number(value);
        assert.ok(Number.isSafeInteger(timeout) && String(timeout) === value && timeout > 0 && timeout <= maximumCompilerTimeout,
          `Compiler timeout must be an integer from 1 to ${maximumCompilerTimeout} milliseconds`);
        options.compilerTimeout = timeout;
      }
    }
  }
  return options;
}

export function verifyTypecheckInputs(root, fileSystem = fs) {
  const boundaries = loadBoundaries(root, fileSystem);
  const read = path => readRegularInput(root, path, 16 * 1024 * 1024, fileSystem, boundaries);
  const config = JSON.parse(read("tsconfig.json"));
  const consumers = currentConsumerPaths();
  for (const path of consumers) read(path);
  for (const group of currentSourceConsumerGroups) for (const path of group.files) {
    read(path);
    assert.ok(!config.exclude.includes(path), `current source consumer excluded: ${path}`);
  }
  return { currentConsumers: consumers.length, currentSourceConsumerGroups };
}

export function requireBuiltPackage(root, fileSystem = fs) {
  const pkg = JSON.parse(readRegularInput(root, "package.json", 300000, fileSystem));
  const targets = entry => {
    if (entry === null) return [];
    if (typeof entry === "string") return entry.includes("*") ? [] : [entry];
    assert.ok(entry && typeof entry === "object" && !Array.isArray(entry), "Invalid export condition");
    return Object.values(entry).flatMap(targets);
  };
  const missing = [...new Set(targets(pkg.exports))].filter(path => !fileSystem.existsSync(join(root, path)));
  if (missing.length) {
    const error = new Error(`Built-package prerequisite missing (${missing.length} files). Run npm run typecheck:all to build once and check source plus current consumers, or npm run build before npm run typecheck. No consumer compilation was attempted.`);
    error.code = "TYPECHECK_BUILD_REQUIRED";
    throw error;
  }
}

export async function buildForTypecheck(root, compile, fileSystem) {
  await assertSafeOutputDirectory(root, join(root, "dist"), fileSystem);
  if (compile("build", [join(root, "scripts/build.mjs")]).status !== 0) throw new Error("Production build failed; stale declarations will not be used for consumer checks.");
  if (!fileSystem) {
    const repositoryRoot = resolve(root, "../..");
    const { buildPackage } = await import("./build.mjs");
    const { buildOptionalPackage } = await import("./build-optional.mjs");
    const { buildBrowserShellOutputs } = await import("../../../scripts/bundle-safe-bash.mjs");
    if ((await buildOptionalPackage({ rootDir: repositoryRoot, compile: buildPackage })).status !== 0) {
      throw new Error("Optional package build failed; stale declarations will not be used for consumer checks.");
    }
    await buildBrowserShellOutputs(repositoryRoot);
  }
}
