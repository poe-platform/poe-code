import assert from "node:assert/strict";
import { test, beforeEach, afterEach } from "node:test";
import { findPackageJSON } from "node:module";
import { pathToFileURL } from "node:url";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";

const own = await import("../dist/index.js");
const oracle = import.meta.resolve("@poe-code/agent-spawn");
// Register with the published oracle's dependencies, which may be nested versions.
const { registerExecutionEnvFactory } = await import(new URL(
  "./dist/index.js", pathToFileURL(findPackageJSON("@poe-code/agent-harness-tools", oracle))
));
const { hostExecutionEnvFactory } = await import(new URL(
  "./dist/index.js", pathToFileURL(findPackageJSON("@poe-code/process-runner", oracle))
));
registerExecutionEnvFactory(hostExecutionEnvFactory);
const original = await import(new URL("./runtime.js", oracle));
let memory;
beforeEach(async () => {
  memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/home/runtime-test/.poe-code", { recursive: true });
  await mkdirFusePath(memory, "/workspace/runtime-test", { recursive: true });
});
afterEach(() => memory.destroy());
const homeDir = "/home/runtime-test",
  cwd = "/workspace/runtime-test";
function input(extra = {}) {
  return {
    cwd,
    env: { MARKER: "retained" },
    argv: ["codex", "private prompt"],
    displayArgv: ["codex", "<prompt>"],
    tool: "spawn",
    context: { homeDir, fs: memory },
    ...extra
  };
}
function comparable(resolved) {
  const spec = Object.fromEntries(Object.entries(resolved.openSpec).filter(([key]) => key !== "state"));
  return {
    factory: {
      type: resolved.factory.type,
      supportsDetach: resolved.factory.supportsDetach,
      supportsWorkspaceTransfer: resolved.factory.supportsWorkspaceTransfer
    },
    detach: resolved.detach,
    spec
  };
}
test("owned runtime resolution retains defaults, host effects and caller identities", async () => {
  const supplied = input({ openSpec: { execution: { captureStdout: false } } });
  const result = await own.resolveSpawnExecution(supplied);
  assert.deepEqual(comparable(result), comparable(await original.resolveSpawnExecution(supplied)));
  assert.equal(result.openSpec.env, supplied.env);
  assert.equal(result.openSpec.jobLabel.argv, supplied.argv);
  assert.equal(result.openSpec.jobLabel.displayArgv, supplied.displayArgv);
  assert.equal(result.openSpec.execution, supplied.openSpec.execution);
  const opened = await result.factory.open(result.openSpec);
  assert.equal(opened.id, "host");
  assert.equal(opened.job, null);
  assert.deepEqual(await opened.uploadWorkspace(), { files: 0, bytes: 0, skipped: [] });
  assert.deepEqual(await opened.downloadWorkspace({ conflictPolicy: "refuse" }), {
    files: 0,
    bytes: 0,
    conflicts: []
  });
  await assert.rejects(opened.detach(), {
    message: "host runtime does not support detach because host has no addressable env"
  });
  await assert.rejects(result.factory.attach("host"), {
    message: "host runtime does not support reattach"
  });
  await opened.close();
});
test("owned runtime rejects removed container configurations", async () => {
  await writeFuseFile(memory, homeDir + "/.poe-code/config.json", new TextEncoder().encode(
    JSON.stringify({ runtime: { type: "docker" } })
  ));
  await assert.rejects(own.resolveSpawnExecution(input()), /runtime.type: expected "host"/);
  await assert.rejects(original.resolveSpawnExecution(input()), /runtime.type: expected "host"/);
});
test("owned runtime capability and malformed configuration diagnostics match the SDK", async () => {
  for (const runtime of [{ detach: true }, { runnerSync: "upload" }]) {
    let expected;
    try {
      await original.resolveSpawnExecution(input({ runtime }));
    } catch (error) {
      expected = error;
    }
    assert.ok(expected);
    await assert.rejects(
      own.resolveSpawnExecution(input({ runtime })),
      (error) => error.name === expected.name && error.message === expected.message
    );
  }
  await writeFuseFile(memory, homeDir + "/.poe-code/config.json", new TextEncoder().encode("{"));
  await assert.rejects(own.resolveSpawnExecution(input()), SyntaxError);
});
