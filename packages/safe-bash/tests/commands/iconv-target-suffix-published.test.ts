import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { iconvCommands } from "../../src/commands/iconv/index.js";

test("published iconv accepts target suffixes through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(iconvCommands());
  t.after(() => shell.dispose());
  const plain = await shell.exec("iconv -f UTF-8 -t ASCII//", { stdin: "A" });
  assert.equal(plain.exitCode, 0, plain.stderr);
  assert.equal(plain.stdout, "A");
  assert.equal(plain.stderr, "");
  const converted = await shell.exec("LC_ALL=C iconv -f UTF-8 -t ASCII//IGNORE,TRANSLIT", { stdin: "é" });
  assert.equal(converted.exitCode, 0, converted.stderr);
  assert.equal(converted.stdout, "?");
  assert.equal(converted.stderr, "");
  const discarded = await shell.exec("LC_ALL=C iconv -f UTF-8 -t ASCII//IGNORE,TRANSLIT", { stdin: Uint8Array.of(0xff, 0x41) });
  assert.equal(discarded.exitCode, 1);
  assert.equal(discarded.stdout, "A");
  assert.equal(discarded.stderr, "");
});
