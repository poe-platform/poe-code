import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { inspectPythonCapabilities } from "./diagnostics.js";

test("Python configuration inspection accepts a FUSE-only filesystem with retained directories", () => {
  const fs = createMemoryFuseFileSystem();
  const report = inspectPythonCapabilities({ createExecutor() {}, fs, requiredFileSystem: ["open", "read", "write", "directory"] });
  assert.deepEqual(report, { configurationValid: true, failures: [] });
});

for (const [requirement, missing, category] of [
  ["open", "release", "filesystem-open"],
  ["read", "read", "filesystem-read"],
  ["write", "write", "filesystem-write"],
  ["directory", "releasedir", "filesystem-directory"],
] as const) test(`Python configuration inspection rejects missing ${missing}`, () => {
  const fs = new Proxy(createMemoryFuseFileSystem(), { get(target, key) { return key === missing ? undefined : Reflect.get(target, key); } });
  const report = inspectPythonCapabilities({ createExecutor() {}, fs, requiredFileSystem: [requirement] });
  assert.equal(report.configurationValid, false);
  assert.deepEqual(report.failures.map(failure => failure.category), [category]);
});

test("Python configuration inspection does not infer inode access from method presence or perform operations", () => {
  let calls = 0;
  const fs = new Proxy(createMemoryFuseFileSystem(), { get(target, key) {
    const value = Reflect.get(target, key);
    return typeof value === "function" ? () => { calls++; throw new Error("operation must be deferred to execution"); } : value;
  } });
  assert.equal(inspectPythonCapabilities({ createExecutor() {}, fs, requiredFileSystem: ["read", "write", "directory"] }).configurationValid, true);
  assert.equal(calls, 0);
});
