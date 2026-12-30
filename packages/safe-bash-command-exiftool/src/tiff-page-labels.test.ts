import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recording from "../tests/tiff-page-labels.json" with { type: "json" };

const signal = new AbortController().signal;
// The synchronous shortcut accepts JPEG/PNG/PDF. Exercise the same TIFF reader
// and display conversion using an EXIF APP1 segment in a JPEG.
function jpegExif(tiff: Uint8Array): Uint8Array {
  const length = tiff.length + 8;
  return new Uint8Array([255, 216, 255, 225, length >> 8, length & 255, 69, 120, 105, 102, 0, 0, ...tiff, 255, 217]);
}
async function run(input: Uint8Array, args: readonly string[], oneByte = false, options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.tif", input);
  const read = fs.read.bind(fs);
  if (oneByte) fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, 1), options);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({
    command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/in.tif"), new Uint8Array(input));
  return { ...result, stdout, stderr };
}

for (const fixture of recording.fixtures) {
  for (const [index, { args, ...expected }] of fixture.cases.entries()) {
    test(`TIFF later-page labels match ${recording.reference}: ${fixture.name} mode ${index}`, async () => {
      const input = Buffer.from(fixture.input, "base64"), original = Buffer.from(input);
      for (const oneByte of [false, true]) assert.deepEqual(await run(input, args, oneByte), expected);
      assert.equal(evalSyncExiftool(undefined, args.map(arg => arg === "in.tif" ? "in.jpg" : arg), () => jpegExif(input)), expected.stdout.replaceAll("in.tif", "in.jpg"));
      assert.deepEqual(input, original);
    });
  }
}

test("TIFF SDK selects later groups and preserves per-tag numeric controls", async () => {
  const input = Buffer.from(recording.fixtures[2]!.input, "base64");
  for (const numeric of [false, true]) {
    const { args } = createExiftoolArguments({
      files: ["in.tif"], tags: ["IFD1:Orientation#", "IFD1:ResolutionUnit"],
      format: "json", groupFamily: 1, numeric,
    }, { signal });
    const result = await run(input, args);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    const expected = [{ SourceFile: "in.tif", "IFD1:Orientation": 6, "IFD1:ResolutionUnit": numeric ? 2 : "inches" }];
    assert.deepEqual(JSON.parse(result.stdout), expected);
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args.map(arg => arg === "in.tif" ? "in.jpg" : arg), () => jpegExif(input))!), [{ ...expected[0], SourceFile: "in.jpg" }]);
  }
});

test("TIFF display conversion applies beyond the second page", async () => {
  const original = Buffer.from(recording.fixtures[2]!.input, "base64");
  const source = new DataView(original.buffer, original.byteOffset, original.length);
  const first = source.getUint32(4, true);
  const second = source.getUint32(first + 2 + source.getUint16(first, true) * 12, true);
  const end = second + 2 + source.getUint16(second, true) * 12;
  const input = new Uint8Array(original.length + end + 4 - second);
  input.set(original);
  const view = new DataView(input.buffer);
  input.set(input.subarray(second, end + 4), original.length);
  view.setUint32(end, original.length, true);
  const args = ["-s3", "-IFD2:Orientation", "-IFD2:ResolutionUnit", "in.tif"];
  assert.deepEqual(await run(input, args), { exitCode: 0, stdout: "Rotate 90 CW\ninches\n", stderr: "" });
  assert.equal(evalSyncExiftool(jpegExif(input), [...args.slice(0, -1), "-"]), "Rotate 90 CW\ninches\n");
});

test("TIFF later-page conversion retains resource limits", async () => {
  const input = Buffer.from(recording.fixtures[2]!.input, "base64");
  const args = ["-s3", "-a", "-Orientation", "-ResolutionUnit", "in.tif"];
  for (const limits of [
    { maxInputBytes: input.length - 1 }, { maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 },
  ]) await assert.rejects(run(input, args, false, { limits }), /(?:budget|bytes) exceeded/);
});
