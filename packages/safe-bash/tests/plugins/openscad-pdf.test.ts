import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { openScadCommands } from "../../src/core.js";

for (const fill of [false, true]) test(`OpenSCAD plugin suppresses zero-width PDF outlines (fill=${fill})`, async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(openScadCommands());
  await writeFuseFile(fs, "/main.scad", new TextEncoder().encode("difference(){square([40,20],center=true);square([10,5],center=true);}"));
  const result = await shell.exec(`openscad /main.scad -o /out.pdf -O export-pdf/show-scale=false -O export-pdf/stroke-width=0 -O export-pdf/fill=${fill}`);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = new TextDecoder().decode(await readFuseFile(fs, "/out.pdf"));
  assert.match(output, /^%PDF-1.4\n/);
  assert.equal(output.match(/\nh\n/g)?.length, 2);
  assert.doesNotMatch(output, /^(?:S|B\*)$/m);
  assert.equal(output.includes("\nf*\n"), fill);
});
