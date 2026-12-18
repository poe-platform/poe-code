import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, lineEndingCommands, Shell } from "../../src/index.js";
import { evalSyncLineEndings } from "../../src/commands/line-endings/index.js";

test("bundled line-ending evaluator defers options that require sequential execution", () => {
  for (const args of [["-q", "a", "-m"], ["-q", "-k", "a"]]) {
    assert.equal(evalSyncLineEndings("dos2unix", undefined, args,
      () => assert.fail("must defer before reading"),
      () => assert.fail("must defer before writing")), undefined);
  }
});

test("bundled line-ending commands preserve operand order and requested timestamps", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["a", "b"]) await writeFuseFile(fs, `/${name}`, Buffer.from("a\r\n"));
  await setattrFusePath(fs, "/a", { mtimeNs: 946684800_000000000n });
  const mtime = (await statFusePath(fs, "/a")).mtimeNs;
  const shell = new Shell({ fs }).use(lineEndingCommands());
  try {
    const result = await shell.exec("dos2unix -q -k a -m b");
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { status: 0, stdout: "", stderr: "" });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), Buffer.from("a\n"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), Buffer.from("\ufeffa\n"));
    assert.deepEqual((await statFusePath(fs, "/a")).mtimeNs, mtime);
  } finally { await shell.dispose(); }
});
