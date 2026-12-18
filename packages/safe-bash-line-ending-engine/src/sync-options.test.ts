import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";
import { evalSyncLineEndings } from "./sync.js";

for (const direction of ["dos2unix", "unix2dos"] as const) {
  const input = Buffer.from(direction === "dos2unix" ? "a\r\n" : "a\n");
  const expected = Buffer.from(direction === "dos2unix" ? "a\n" : "a\r\n");

  test(`${direction} defers interleaved options before accessing files`, () => {
    for (const args of [
      ["-q", "a", "-m"],
      ["-q", "a", "-m", "b"],
      ["-O", "a", "-e", "b"],
      ["-", "-m"],
      ["-q", "-n", "a", "-m", "b"],
    ]) {
      assert.equal(evalSyncLineEndings(direction, input, args,
        () => assert.fail("fallback must precede reads"),
        () => assert.fail("fallback must precede writes")), undefined);
    }
  });

  test(`${direction} defers metadata options unsupported by synchronous callbacks`, () => {
    for (const flag of ["-k", "--keepdate", "--allow-chown", "--no-allow-chown"]) {
      assert.equal(evalSyncLineEndings(direction, undefined, ["-q", flag, "a"],
        () => assert.fail("metadata requires the asynchronous filesystem"),
        () => assert.fail("metadata fallback must not write")), undefined);
    }
  });

  test(`${direction} still converts leading options and literal option-like file names`, () => {
    for (const args of [["-q", "-m", "a"], ["-q", "-m", "--", "-k"]]) {
      const writes: Array<[string, Uint8Array]> = [];
      assert.deepEqual(evalSyncLineEndings(direction, undefined, args, () => input,
        (name, bytes) => { writes.push([name, bytes]); return true; }), new Uint8Array());
      assert.deepEqual(writes, [[args.at(-1), new Uint8Array(Buffer.concat([Buffer.from("\ufeff"), expected]))]]);
    }
    assert.equal(evalSyncLineEndings(direction, undefined, ["-q", "a"],
      () => new Uint8Array(16385), () => assert.fail("oversized input must defer")), undefined);
  });

  // The documented command contract processes each operand with the flags
  // encountered so far. The sync evaluator must defer this sequence intact.
  test(`${direction} sequential execution applies a later BOM flag only to later files`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const name of ["a", "b"]) await writeFuseFile(fs, `/${name}`, input);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createLineEndingExecutor(direction, {})({
      command: direction, args: ["-q", "a", "-m", "b"], fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() },
      { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), Buffer.concat([Buffer.from("\ufeff"), expected]));
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  });
}
