import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { iconvCommands } from "../../src/commands/iconv/index.js";

test("published iconv accepts abbreviated options and empty locale encodings through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(iconvCommands());
  t.after(() => shell.dispose());
  const converted = await shell.exec("LC_ALL=C.UTF-8 iconv --from= --to=UTF-8", { stdin: "café" });
  assert.equal(converted.exitCode, 0);
  assert.equal(converted.stdout, "café");
  assert.equal(converted.stderr, "");
  const ambiguous = await shell.exec("iconv --ver");
  assert.equal(ambiguous.exitCode, 64);
  assert.equal(ambiguous.stdout, "");
  assert.equal(ambiguous.stderr, "iconv: ambiguous option: --ver\n");
});

test("published iconv resolves legacy aliases through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(iconvCommands());
  t.after(() => shell.dispose());
  const converted = await shell.exec("iconv -f cp819 -t UTF-8", { stdin: Uint8Array.of(0xe9) });
  assert.equal(converted.exitCode, 0, converted.stderr);
  assert.equal(converted.stdout, "é");
  assert.equal(converted.stderr, "");
  const japanese = await shell.exec("iconv -f MS_KANJI -t ujis | iconv -f UJIS -t UTF-8", { stdin: Uint8Array.of(0x82, 0xa0) });
  assert.equal(japanese.exitCode, 0, japanese.stderr);
  assert.equal(japanese.stdout, "あ");
  assert.equal(japanese.stderr, "");
});
