import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/core";
import { resolveSpawnExecution } from "@poe-code/agent-spawn-rust";

test("native spawn runtime shares the caller's public SafeFS", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/.poe-code", { recursive: true });
  const config = new TextEncoder().encode('{"runtime":{"type":"host"}}');
  await writeFuseFile(fs, "/repo/.poe-code/config.json", config);
  const input = {
    cwd: "/repo",
    env: {},
    argv: ["codex", "exec"],
    tool: "spawn",
    context: { homeDir: "/home/user", fs }
  };
  await assert.rejects(resolveSpawnExecution({ ...input, cwd: "/invalid\0" }),
    error => error.constructor === FsError && error.code === "EINVAL");

  const runtime = await resolveSpawnExecution(input);
  assert.equal(runtime.factory.type, "host");
  assert.equal(runtime.openSpec.cwd, input.cwd);
  const environment = await runtime.factory.open(runtime.openSpec);
  await environment.close();
  assert.deepEqual(await readFuseFile(fs, "/repo/.poe-code/config.json"), config);
});
