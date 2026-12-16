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
