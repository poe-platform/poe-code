import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff preserves escaped shell literals in exclusions", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const side of ["left", "right"]) {
    await mkdirFusePath(fs, `/${side}`);
    for (const name of ["a", "keep"]) await writeFuseFile(fs, `/${side}/${name}`, new TextEncoder().encode(side + "\n"));
  }
  await writeFuseFile(fs, "/patterns", new TextEncoder().encode("\\a\n"));
  for (const exclusion of ["-x '\\a'", "-X /patterns"]) {
    const result = await shell.exec(`diff -rq ${exclusion} /left /right`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "Files /left/keep and /right/keep differ\n", ""]);
  }
});
