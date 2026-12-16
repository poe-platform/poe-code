import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bytes, run } from "./helpers.js";

// GNU dd's dsync/sync open flags govern writes, not reads (O_RSYNC is not set).
for (const flag of ["dsync", "sync", "dsync,sync"]) {
  test(`input ${flag} copies named files and stdin without synchronizing input`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input", bytes("abcd"));
      const synchronizations: boolean[] = [];
      const fsync = fs.fsync!;
      fs.fsync = async (ino, fh, dataOnly, options) => {
        synchronizations.push(dataOnly);
        await fsync(ino, fh, dataOnly, options);
      };
      for (const input of [["if=/input"], []]) {
        const result = await run([...input, `iflag=${flag}`, "bs=2", "count=1", "status=none"], bytes("abcd"), { fs });
        assert.deepEqual(result, { exitCode: 0, stdout: bytes("ab"), stderr: "" });
      }
      assert.deepEqual(synchronizations, []);
      assert.deepEqual(await readFuseFile(fs, "/input"), bytes("abcd"));
      const output = await run(["of=/output", `oflag=${flag}`, "bs=2", "status=none"], bytes("abcd"), { fs });
      assert.deepEqual(output, { exitCode: 0, stdout: bytes(""), stderr: "" });
      assert.deepEqual(synchronizations, flag === "dsync" ? [true, true] : [false, false]);
      assert.deepEqual(await readFuseFile(fs, "/output"), bytes("abcd"));
    } finally { await fs.destroy(); }
  });
}
