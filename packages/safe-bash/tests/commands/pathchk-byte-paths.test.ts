import assert from "node:assert/strict";
import test from "node:test";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pathchkCommands } from "../../src/commands/pathchk/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled pathchk preserves raw-byte ancestors in direct execution and substitution", async t => {
  const memory = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  // Model a byte-capable provider on the UTF-8 memory backend.
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) =>
      memory.lookup(parent, name.length === 1 && name[0] === 255 ? encoder.encode("raw") : name, options),
  };
  const contents = encoder.encode("unchanged");
  await writeFuseFile(fs, "/raw", contents);
  await mkdirFusePath(fs, "/\ufffd");
  const shell = new Shell({ fs }).use(pathchkCommands());
  t.after(() => shell.dispose());
  for (const command of ["pathchk $'\\xff/child'", "result=$(pathchk $'\\xff/child')"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "pathchk: ''$'\\357\\277\\275''/child': Not a directory\n");
  }
  const neighbor = await shell.exec("pathchk '\ufffd/child'");
  assert.equal(neighbor.exitCode, 0);
  assert.equal(neighbor.stdout, "");
  assert.equal(neighbor.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/raw"), contents);
});
