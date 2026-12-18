import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLsCommand } from "../src/commands/ls/index.js";

test("bundled ls stops silently after its first closed output write", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/d");
  const args = ["/d/a", "/d/b", "/d/z"];
  for (const path of args) await writeFuseFile(fs, path, new Uint8Array());
  const write = t.mock.fn(async () => { throw new FsError("EPIPE"); });
  const diagnostic = t.mock.fn(async () => {});
  const context: CommandContext = {
    command: "ls", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { write }, stderr: { write: diagnostic },
  };
  assert.equal((await createLsCommand().execute(context)).exitCode, 141);
  assert.equal(write.mock.callCount(), 1);
  assert.equal(diagnostic.mock.callCount(), 0);
});
