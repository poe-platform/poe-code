import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvclean avoids rebuilding incomplete joins and preserves overlapping repairs", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvkitCommands({ limits: { maxWork: 2048 } }));
  t.after(() => shell.dispose());
  const incomplete = await shell.exec("csvclean --join-short-rows --omit-error-rows", { stdin: "a,b\n" + "x\n".repeat(64) });
  assert.equal(incomplete.exitCode, 0, incomplete.stderr);
  assert.equal(incomplete.stdout, "a,b\n");
  assert.equal(incomplete.stderr, "");
  const repaired = await shell.exec("csvclean --join-short-rows --separator '|' --omit-error-rows", {
    stdin: "a,b,c,d\ndrop,old,value\nkeep,tail,last\nright,end\n"
  });
  assert.equal(repaired.exitCode, 0, repaired.stderr);
  assert.equal(repaired.stdout, "a,b,c,d\nkeep,tail,last|right,end\n");
  assert.equal(repaired.stderr, "");
});
