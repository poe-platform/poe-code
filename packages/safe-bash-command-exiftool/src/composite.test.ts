import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture, jpegFrameScan } from "../tests/fixtures.js";

const signal = new AbortController().signal;
async function invoke(args: readonly string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, options?: ExiftoolCommandOptions, executionSignal = signal) {
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: executionSignal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// ExifTool 13.59 -e/--composite: extract existing tags only. Explicit
// selection does not restore ImageSize; -f supplies the missing marker.
for (const [file, bytes, width, height] of [
  ["a.png", fixture("Hello"), 1, 1],
  ["a.jpg", new Uint8Array([255, 216, ...jpegFrameScan]), 64, 32],
  ["a.webp", new Uint8Array([82,73,70,70,22,0,0,0,87,69,66,80,86,80,56,88,10,0,0,0,0,0,0,0,1,0,0,2,0,0]), 2, 3],
] as const) {
  test(`${file}: composite suppression preserves stored dimensions and source bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/" + file, bytes);
    for (const [flags, expected] of [
      [["-s3", "-ImageSize"], `${width}x${height}\n`],
      [["-e", "-s3", "-ImageSize"], ""],
      [["--composite", "-f", "-s3", "-ImageSize"], "-\n"],
      [["-e", "-s3", "-ImageWidth", "-ImageHeight"], `${width}\n${height}\n`],
    ] as const) {
      const args = [...flags, file];
      assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: expected, stderr: "" });
      if (file !== "a.webp") assert.equal(evalSyncExiftool(undefined, args, () => bytes), expected);
    }
    const all = await invoke(["-e", "-j", file], fs);
    assert.equal(all.exitCode, 0, all.stderr);
    assert.equal(all.stderr, "");
    const tags = JSON.parse(all.stdout)[0];
    assert.equal(tags.ImageSize, undefined);
    assert.equal(tags.ImageWidth, width);
    assert.equal(tags.ImageHeight, height);
    assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
  });
}

test("SDK composite false shares CLI behavior and uppercase -E still escapes values", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", fixture("<Title>"));
  for (const composite of [false, true, undefined]) {
    const args = createExiftoolArguments({ files: ["a.png"], tags: ["ImageSize"], style: "values", ...(composite === undefined ? {} : { composite }) }, { signal }).args;
    assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: composite === false ? "" : "1x1\n", stderr: "" });
  }
  assert.deepEqual(await invoke(["-E", "-s3", "-Title", "a.png"], fs), { exitCode: 0, stdout: "&lt;Title&gt;\n", stderr: "" });
});

test("suppression keeps source admission, validation and resource limits", async () => {
  const fs = createMemoryFuseFileSystem(), bytes = fixture();
  await writeFuseFile(fs, "/a.png", bytes);
  const read = fs.read.bind(fs);
  let bytesRead = 0;
  fs.read = async (...args) => { const bytes = await read(...args); bytesRead += bytes.length; return bytes; };
  const args = ["-e", "-s3", "-ImageSize", "a.png"];
  assert.deepEqual(await invoke(args, fs, { limits: { maxInputBytes: bytes.length } }), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(bytesRead, bytes.length);
  for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }]) {
    await assert.rejects(invoke(args, fs, { limits }), /budget exceeded/);
  }
  await assert.rejects(invoke(["-e", "-s3", "-ImageWidth", "a.png"], fs, { limits: { maxOutputBytes: 1 } }), /output budget exceeded/);
  const count = await invoke(args, fs, { limits: { maxArguments: 3 } });
  assert.equal(count.exitCode, 1);
  assert.match(count.stderr, /argument count exceeded/);
  await assert.rejects(invoke(args, fs, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
  const corrupt = bytes.slice();
  corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1;
  await writeFuseFile(fs, "/a.png", corrupt);
  const invalid = await invoke(args, fs);
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /CRC mismatch/);
});
