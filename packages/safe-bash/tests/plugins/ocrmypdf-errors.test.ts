import assert from "node:assert/strict";
import test from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ocrmypdfCommands } from "../../src/commands/ocrmypdf/index.js";

test("published OCR command preserves diagnostics and compatibility version through the shell", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ocrmypdfCommands());
  context.after(() => shell.dispose());
  const invalid = await shell.exec("ocrmypdf --unknown");
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /Unsupported ocrmypdf option/);
  const missing = await shell.exec("ocrmypdf /missing.pdf /out.pdf");
  assert.equal(missing.exitCode, 2);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /ENOENT/);
  await assert.rejects(statFusePath(fs, "/out.pdf"));
  const version = await shell.exec("ocrmypdf --version");
  assert.deepEqual([version.exitCode, version.stdout, version.stderr], [0, "16.10.4+poe\n", ""]);
});
