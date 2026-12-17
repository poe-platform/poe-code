import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, lineEndingCommands, Shell } from "../../src/index.js";

test("bundled line-ending commands convert UTF-16 to the locale encoding in files and pipelines", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from("\ufeffcafé\n", "utf16le");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs, env: { LC_ALL: "en_US.ISO-8859-1" } }).use(lineEndingCommands());
  try {
    const result = await shell.exec("unix2dos -r -n input output && dos2unix < output");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(99, 97, 102, 0xe9, 10));
    assert.equal(result.stderr, "unix2dos: converting UTF-16LE file input to ISO-8859-1 file output in DOS format...\n");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
    assert.deepEqual(await readFuseFile(fs, "/output"), Uint8Array.of(99, 97, 102, 0xe9, 13, 10));
  } finally { await shell.dispose(); }
});
