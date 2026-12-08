import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "../../../safe-fs/src/fs/memory/index.js";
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
  const backing = new MemoryFileSystem();
  const fs = backing.fuse!;
  assert.deepEqual(await run(fs, "mkdir", ["-p", "/work/sub"]), { exitCode: 0, stderr: "" });
  await backing.writeFile("/work/file", Uint8Array.of(7));
  assert.deepEqual(await run(fs, "ln", ["/work/file", "/work/alias"]), { exitCode: 0, stderr: "" });
  assert.deepEqual(await run(fs, "mv", ["/work/alias", "/work/moved"]), { exitCode: 0, stderr: "" });
  assert.deepEqual(await backing.readFile("/work/moved"), Uint8Array.of(7));
  assert.deepEqual(await run(fs, "rmdir", ["/work/sub"]), { exitCode: 0, stderr: "" });
  await fs.destroy();
});

test("recursive rm permanently unlinks and never calls explicit trash", async () => {
  const backing = new MemoryFileSystem();
  await backing.mkdir("/work/sub", { recursive: true });
  await backing.writeFile("/work/sub/file", Uint8Array.of(7));
  const core = backing.fuse!;
  const fs = { ...core, async trashPut() { assert.fail("rm must never send entries to trash"); } };
  assert.deepEqual(await run(fs, "rm", ["-r", "/work"]), { exitCode: 0, stderr: "" });
  await assert.rejects(backing.stat("/work"), { code: "ENOENT" });
  await core.destroy();
});
