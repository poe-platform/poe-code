import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("published ls resolves virtual owners and preserves metadata flags through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("agent:x:0:0::/:/bin/sh\n"));
  await writeFuseFile(fs, "/etc/group", new TextEncoder().encode("staff:x:0:\n"));
  await writeFuseFile(fs, "/d/a", new Uint8Array(1));
  await writeFuseFile(fs, "/d/b", new Uint8Array(1234));
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(lsCommands());
  t.after(() => shell.dispose());
  const named = await shell.exec("ls -l --time-style=+X /d");
  assert.equal(named.exitCode, 0, named.stderr);
  assert.equal(named.stderr, "");
  assert.equal(named.stdout, "total ?\n-rw-rw-rw- 1 agent staff    1 X a\n-rw-rw-rw- 1 agent staff 1234 X b\n");
  const numeric = await shell.exec("ls -nsZ --block-size=1K --time-style=+X /d");
  assert.equal(numeric.exitCode, 0, numeric.stderr);
  assert.equal(numeric.stderr, "");
  assert.equal(numeric.stdout, "total ?\n? -rw-rw-rw- 1 0 0 ? 1 X a\n? -rw-rw-rw- 1 0 0 ? 2 X b\n");
});
