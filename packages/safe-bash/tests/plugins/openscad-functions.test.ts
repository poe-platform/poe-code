import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { openScadCommands } from "../../src/core.js";

for (const hard of [false, true]) test(`OpenSCAD plugin names unknown functions (hardwarnings=${hard})`, async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(openScadCommands());
  await writeFuseFile(fs, "/main.scad", new TextEncoder().encode('echo("BEFORE");echo(missing());echo("AFTER");cube(1);'));
  const result = await shell.exec(`openscad /main.scad -o /out.off ${hard ? "--hardwarnings" : ""}`);
  assert.equal(result.exitCode, hard ? 1 : 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.stderr.split("\n").filter(line => line.startsWith("WARNING:")), [
    "WARNING: Ignoring unknown function 'missing' in file /main.scad, line 1"
  ]);
  assert.deepEqual(result.stderr.split("\n").filter(line => line.startsWith("ECHO:")),
    hard ? ['ECHO: "BEFORE"'] : ['ECHO: "BEFORE"', 'ECHO: undef', 'ECHO: "AFTER"']);
  if (hard) await assert.rejects(readFuseFile(fs, "/out.off"), { code: "ENOENT" });
  else assert.match(new TextDecoder().decode(await readFuseFile(fs, "/out.off")), /^OFF\s/);
});
