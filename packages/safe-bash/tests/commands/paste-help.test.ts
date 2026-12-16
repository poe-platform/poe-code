import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { pasteCommands } from "../../src/commands/paste/index.js";
import { Shell } from "../../src/shell/index.js";

test("published paste help explains stdin without reading operands", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pasteCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("paste --help /missing");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("With no FILE, or when FILE is -, read standard input."));
  assert.ok(result.stdout.includes("reuse characters from LIST instead of TABs"));
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);

  const merged = await shell.exec("paste -sd,", { stdin: "a\nb\n" });
  assert.equal(merged.stdout, "a,b\n");
  assert.equal(merged.stderr, "");
  assert.equal(merged.exitCode, 0);
});
