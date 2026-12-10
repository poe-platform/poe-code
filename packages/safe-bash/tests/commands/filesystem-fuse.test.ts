import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { toByteSource, type CommandContext } from "../../src/contracts/index.js";

async function run(fs: CommandContext["fs"], name: string, args: string[]) {
  let stderr = "";
  const result = await filesystemCommands().find(command => command.name === name)!.execute({
    command: name, args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stderr };
}

test("filesystem command family operates on the inode-only contract", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = backing;
  assert.deepEqual(await run(fs, "mkdir", ["-p", "/work/sub"]), { exitCode: 0, stderr: "" });
  await writeFuseFile(backing, "/work/file", Uint8Array.of(7));
  assert.deepEqual(await run(fs, "ln", ["/work/file", "/work/alias"]), { exitCode: 0, stderr: "" });
  assert.deepEqual(await run(fs, "mv", ["/work/alias", "/work/moved"]), { exitCode: 0, stderr: "" });
  assert.deepEqual(await readFuseFile(backing, "/work/moved"), Uint8Array.of(7));
  assert.deepEqual(await run(fs, "rmdir", ["/work/sub"]), { exitCode: 0, stderr: "" });
  await fs.destroy();
});

test("recursive rm permanently unlinks and never calls explicit trash", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work/sub", { recursive: true });
  await writeFuseFile(backing, "/work/sub/file", Uint8Array.of(7));
  const core = backing;
  const fs = { ...core, async trashPut() { assert.fail("rm must never send entries to trash"); } };
  assert.deepEqual(await run(fs, "rm", ["-r", "/work"]), { exitCode: 0, stderr: "" });
  await assert.rejects(statFusePath(backing, "/work"), { code: "ENOENT" });
  await core.destroy();
});
