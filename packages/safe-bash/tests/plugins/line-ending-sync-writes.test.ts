import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, lineEndingCommands, Shell } from "../../src/index.js";
import { evalSyncLineEndings } from "../../src/commands/line-endings/index.js";

test("bundled line-ending evaluator defers multiple writes before mutation", () => {
  let writes = 0;
  assert.equal(evalSyncLineEndings("dos2unix", undefined, ["-q", "-l", "first", "second"],
    () => Buffer.from("a\r\n"), () => ++writes !== 2), undefined);
  assert.equal(writes, 0);
});

test("bundled line-ending commands convert multiple files after synchronous fallback", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Buffer.from("a\r\n"));
  await writeFuseFile(fs, "/second", Buffer.from("b\r\n"));
  const shell = new Shell({ fs }).use(lineEndingCommands());
  try {
    const result = await shell.exec("dos2unix -q -l first second");
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.equal(Buffer.from(await readFuseFile(fs, "/first")).toString(), "a\n\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/second")).toString(), "b\n\n");
  } finally { await shell.dispose(); }
});
