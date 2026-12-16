import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { idCommands } from "../../src/commands/id/index.js";

test("published id prefers exact usernames and accepts forced numeric UIDs", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc", { recursive: true });
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode(
    "alice:x:42:42::/:/bin/sh\n42:x:2000:2000::/:/bin/sh\n"));
  const shell = new Shell({ fs }).use(idCommands());
  t.after(() => shell.dispose());
  for (const [command, stdout] of [["id -u 42", "2000\n"], ["id -un +42", "alice\n"], ["id -u alice", "42\n"]]) {
    assert.partialDeepStrictEqual(await shell.exec(command!), { exitCode: 0, stdout, stderr: "" });
  }
  assert.partialDeepStrictEqual(await shell.exec("id -u +missing"), {
    exitCode: 1, stdout: "", stderr: "id: '+missing': no such user\n",
  });
});
