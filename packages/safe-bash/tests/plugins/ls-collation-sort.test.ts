import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls respects collation and GNU version ordering", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of ["a", "ä", "z", "v1", "v1~rc", "v2", "v10"]) await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  const shell = new Shell({ fs, env: { LC_ALL: "de_DE.UTF-8" } }).use(lsCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["ls /d", "a\nä\nv1\nv1~rc\nv10\nv2\nz\n"],
    ["ls -v /d", "a\nv1~rc\nv1\nv2\nv10\nz\nä\n"],
  ]) {
    const result = await shell.exec(command!);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
  const invalid = await shell.exec("LC_ALL=xx_YY.UTF-8 ls /d");
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("unsupported LC_COLLATE locale"), invalid.stderr);
});
