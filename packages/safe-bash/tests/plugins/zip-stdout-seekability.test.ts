import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { zipCommands } from "../../src/commands/zip/index.js";

test("bundled ZIP distinguishes a retained output file from a captured stream without an eager hint", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(zipCommands());
  t.after(() => shell.dispose());
  const redirected = await shell.exec("zip -q0 - - >out", { stdin: "hello" });
  assert.equal(redirected.exitCode, 0, redirected.stderr);
  assert.equal(redirected.stderr, "");
  const file = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(file.readUInt32LE(0), 0x04034b50);
  assert.equal(file.readUInt16LE(6) & 8, 0);

  const captured = await shell.exec("zip -q - -", { stdin: "hello" });
  assert.equal(captured.exitCode, 0, captured.stderr);
  assert.equal(captured.stderr, "");
  const stream = Buffer.from(captured.stdoutBytes);
  assert.equal(stream.readUInt32LE(0), 0x04034b50);
  assert.equal(stream.readUInt16LE(6) & 8, 8);
});
