import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { iconvCommands } from "../../src/commands/iconv/index.js";

test("published iconv opens its output only after conversion produces bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(iconvCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/result", Buffer.from("KEEP"));
  const empty = await shell.exec("iconv -f UTF-8 -t UTF-8 -o /result");
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stdout, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "KEEP");
  const invalid = await shell.exec("iconv -f UTF-8 -t UTF-8 -o /result", { stdin: Uint8Array.of(255) });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stderr, "iconv: illegal input sequence at position 0\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "KEEP");
  const valid = await shell.exec("iconv -f UTF-8 -t UTF-8 -o /result", { stdin: "A" });
  assert.equal(valid.exitCode, 0, valid.stderr);
  assert.equal(valid.stdout, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "A");
});
