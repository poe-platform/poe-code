import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { idCommands } from "../../src/commands/id/index.js";

test("published id reports missing group names without inventing a name", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc", { recursive: true });
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("alice:x:1234:2345::/:/bin/sh\n"));
  const shell = new Shell({ fs }).use(idCommands());
  t.after(() => shell.dispose());
  assert.partialDeepStrictEqual(await shell.exec("id -gn alice"), {
    exitCode: 1, stdout: "2345\n", stderr: "id: cannot find name for group ID 2345\n",
  });
  assert.partialDeepStrictEqual(await shell.exec("id alice"), {
    exitCode: 0, stdout: "uid=1234(alice) gid=2345 groups=2345\n", stderr: "",
  });
});
