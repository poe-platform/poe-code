import assert from "node:assert/strict";
import { test } from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { touchCommands } from "../../src/commands/touch/index.js";

test("bundled touch preserves nanoseconds through explicit and reference-relative dates", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(touchCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("touch -d '@1577934245.123456789' /reference && touch -r /reference -d '1 second' /relative");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  const reference = await statFusePath(fs, "/reference");
  assert.equal(reference.atimeNs, 1577934245123456789n);
  assert.equal(reference.mtimeNs, 1577934245123456789n);
  const relative = await statFusePath(fs, "/relative");
  assert.equal(relative.atimeNs, 1577934246123456789n);
  assert.equal(relative.mtimeNs, 1577934246123456789n);
});
