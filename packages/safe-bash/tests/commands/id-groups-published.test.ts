import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { idCommands } from "../../src/commands/id/index.js";

test("published id includes primary groups and retains configured membership", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc", { recursive: true });
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("alice:x:1000:1000::/:/bin/sh\n"));
  await writeFuseFile(fs, "/etc/group", new TextEncoder().encode(
    "users:x:1000:\nadmins:x:2000:\nextra:x:3000:\naccount-only:x:4000:alice\n"));
  const shell = new Shell({ fs }).use(idCommands({
    uid: 1000, gid: 1000, egid: 2000, groups: [{ gid: 3000, name: "old" }],
  }));
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["id -G", "1000 2000 3000\n"],
    ["id -Gn", "users admins extra\n"],
    ["id -g", "2000\n"],
    ["id -G alice", "1000 4000\n"],
  ] as const) {
    assert.partialDeepStrictEqual(await shell.exec(command), { exitCode: 0, stdout, stderr: "" });
  }
});
