import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { moreCommands } from "../../src/commands/more/index.js";

test("bundled more searches using locale and preserves selected bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(moreCommands());
  t.after(() => shell.dispose());
  const input = Buffer.from("skip\nCafé\n\n\nÿ\0", "latin1");
  await writeFuseFile(fs, "/input", input);
  // The string argument is UTF-8; it cannot match the single Latin-1 byte E9.
  const mismatch = await shell.exec("LC_ALL=fr_FR.ISO-8859-1 LESSCHARSET=utf-8 more -s +/Café /input");
  assert.equal(mismatch.exitCode, 1);
  assert.equal(mismatch.stderr, "more: Pattern not found\n");
  assert.deepEqual(Buffer.from(mismatch.stdoutBytes), Buffer.from("::::::::::::::\n/input\n::::::::::::::\nskip\nCafé\n\nÿ\0", "latin1"));
  const result = await shell.exec("LC_ALL=fr_FR.ISO-8859-1 LESSCHARSET=utf-8 more -s '+/^Caf.$' /input");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from("::::::::::::::\n/input\n::::::::::::::\nCafé\n\nÿ\0", "latin1"));
  const selected = await shell.exec("more +2 /input");
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(selected.stderr, "");
  assert.deepEqual(Buffer.from(selected.stdoutBytes), Buffer.concat([Buffer.from("::::::::::::::\n/input\n::::::::::::::\n"), input.subarray(5)]));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);

  const utf8 = Buffer.from("skip\nCafé\n\n\nÿ\0");
  await writeFuseFile(fs, "/input", utf8);
  for (const pattern of ["Café", "^Caf..$", "^Caf.$"]) {
    const found = pattern !== "^Caf.$";
    const result = await shell.exec(`LC_ALL=fr_FR.ISO-8859-1 LESSCHARSET=utf-8 more -s '+/${pattern}' /input`);
    assert.equal(result.exitCode, found ? 0 : 1, result.stderr);
    assert.equal(result.stderr, found ? "" : "more: Pattern not found\n");
    assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(`::::::::::::::\n/input\n::::::::::::::\n${found ? "" : "skip\n"}Café\n\nÿ\0`));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), utf8);
  }
});
