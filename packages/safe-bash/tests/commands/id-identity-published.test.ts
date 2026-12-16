import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { idCommands } from "../../src/commands/id/index.js";

test("published id keeps process IDs and resolves current and named identities", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc", { recursive: true });
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("alice:x:2000:2100::/:/bin/sh\n"));
  await writeFuseFile(fs, "/etc/group", new TextEncoder().encode("staff:x:1100:\n"));
  const shell = new Shell({ fs, env: { UID: "1000", GID: "1100", USER: "alice" } }).use(idCommands({
    accounts: [{ uid: 3000, euid: 4000, gid: 3100, egid: 4100, user: "charlie", group: "team" }],
  }));
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["id -ur", "1000\n"], ["id -u alice", "2000\n"], ["id -u charlie", "3000\n"], ["id -u root", "0\n"],
  ] as const) {
    assert.partialDeepStrictEqual(await shell.exec(command), { exitCode: 0, stdout, stderr: "" });
  }
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("alice:x:1000:1100::/:/bin/sh\n"));
  assert.partialDeepStrictEqual(await shell.exec("id -un"), { exitCode: 0, stdout: "alice\n", stderr: "" });
  assert.partialDeepStrictEqual(await shell.exec("id -gn"), { exitCode: 0, stdout: "staff\n", stderr: "" });
});
