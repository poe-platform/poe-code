import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvkit preserves numeric/null cells through cleaning and JSON output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode('"name","n","empty"\n"keep",2,\n');
  await writeFuseFile(fs, "/input", input);
  const cleaned = await shell.exec("csvclean -u4 --length-mismatch /input > /clean");
  assert.equal(cleaned.exitCode, 0, cleaned.stderr);
  assert.equal(cleaned.stdout, "");
  assert.equal(cleaned.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/clean")), "name,n,empty\nkeep,2.0,\n");
  const json = await shell.exec("csvjson -u4 -I -y0 --stream /input");
  assert.equal(json.exitCode, 0, json.stderr);
  assert.equal(json.stdout, '{"name": "keep", "n": 2.0, "empty": null}\n');
  assert.equal(json.stderr, "");
  const table = await shell.exec("csvjson -u4 -I -y0 --blanks /input");
  assert.equal(table.exitCode, 0, table.stderr);
  assert.equal(table.stdout, '[{"name": "keep", "n": "2.0", "empty": null}]');
  assert.equal(table.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});

test("bundled csvstat strips integer-format terminal zeroes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", new TextEncoder().encode("n\n10\n"));
  const result = await shell.exec("csvstat -y0 --max --decimal-format %i /input");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "1\n");
  assert.equal(result.stderr, "");
});
