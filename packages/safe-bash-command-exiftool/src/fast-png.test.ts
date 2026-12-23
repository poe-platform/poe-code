import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
// Recorded ExifTool 13.59 case: Title=Late follows IDAT.
const after = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c6360000200000500017a5eab3f0000000a744558745469746c65004c617465640033ca0000000049454e44ae426082", "hex"));
const before = new Uint8Array(Buffer.concat([after.subarray(0, 33), after.subarray(56, 78), after.subarray(33, 56), after.subarray(78)]));
async function invoke(args: readonly string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, options?: ExiftoolCommandOptions, executionSignal = signal) {
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: executionSignal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("fast2 reads only metadata before IDAT in async and synchronous extraction", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const bytes of [before, after]) {
    await writeFuseFile(fs, "/a.png", bytes);
    for (const fast of [undefined, "-fast", "-fast2"]) {
      const args = [...(fast ? [fast] : []), "-s3", "-Title", "a.png"];
      const expected = fast === "-fast2" && bytes === after ? "" : "Late\n";
      assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: expected, stderr: "" });
      assert.equal(evalSyncExiftool(undefined, args, () => bytes), expected);
    }
    assert.deepEqual(await readFuseFile(fs, "/a.png"), bytes);
  }
});

test("SDK fast2 shares extraction and does not affect metadata writes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", after);
  const args = createExiftoolArguments({ files: ["a.png"], fast: 2, tags: ["Title"], style: "values" }, { signal }).args;
  assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await invoke(["-fast2", "-Title=New", "-overwrite_original", "a.png"], fs), { exitCode: 0, stdout: "    1 image files updated\n", stderr: "" });
  assert.deepEqual(await invoke(["-s3", "-Title", "a.png"], fs), { exitCode: 0, stdout: "New\n", stderr: "" });
});

test("fast2 stops before IDAT payload validation and never scans the tail", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const bytes of [after.subarray(0, 41), new Uint8Array([...after.subarray(0, 41), 0xff])]) {
    await writeFuseFile(fs, "/a.png", bytes);
    assert.deepEqual(await invoke(["-fast2", "-s3", "-ImageWidth", "a.png"], fs), { exitCode: 0, stdout: "1\n", stderr: "" });
    const ordinary = await invoke(["-s3", "-ImageWidth", "a.png"], fs);
    assert.equal(ordinary.exitCode, 1);
    assert.equal(ordinary.stdout, "");
    assert.match(ordinary.stderr, /truncated/);
  }
  const corrupt = before.slice();
  corrupt[54] = corrupt[54]! ^ 1;
  await writeFuseFile(fs, "/a.png", corrupt);
  assert.match((await invoke(["-fast2", "-Title", "a.png"], fs)).stderr, /CRC/);
});

test("fast2 preserves acquisition, argument, output and cumulative resource bounds and cancellation", async () => {
  const fs = createMemoryFuseFileSystem(), bytes = fixture("Title");
  await writeFuseFile(fs, "/a.png", bytes);
  const args = ["-fast2", "-s3", "-Title", "a.png"];
  for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(args, fs, { limits }), /budget exceeded|output bytes exceeded/);
  }
  assert.match((await invoke(args, fs, { limits: { maxArguments: 3 } })).stderr, /argument count exceeded/);
  await assert.rejects(invoke(args, fs, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
});

test("fast2 keeps header validation and refuses unsupported levels and formats", async () => {
  const fs = createMemoryFuseFileSystem();
  const missingHeader = new Uint8Array(Buffer.concat([after.subarray(0, 8), after.subarray(33)]));
  await writeFuseFile(fs, "/a.png", missingHeader);
  const invalid = await invoke(["-fast2", "-Title", "a.png"], fs);
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /IHDR/);
  assert.throws(() => createExiftoolArguments({ files: ["a.png"], fast: 3 as 2 }, { signal }), /fast level/);
  assert.match((await invoke(["-fast3", "a.png"], fs)).stderr, /not yet supported/);
  await writeFuseFile(fs, "/a.png", after.subarray(0, 41));
  const write = await invoke(["-fast2", "-Title=New", "a.png"], fs);
  assert.equal(write.exitCode, 1);
  assert.match(write.stderr, /truncated/);
  assert.deepEqual(await readFuseFile(fs, "/a.png"), after.subarray(0, 41));
  await writeFuseFile(fs, "/a.gif", new TextEncoder().encode("GIF89a"));
  assert.match((await invoke(["-fast2", "a.gif"], fs)).stderr, /only for PNG and JPEG/);
});
