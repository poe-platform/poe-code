import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, editJpeg, inspectJpeg, type EngineOptions } from "./index.js";
import { ResourceLimitError, Resources } from "./resources.js";
import { jpegFrameScan } from "../tests/fixtures.js";

const assignments = [{ name: "Orientation", value: "1", numeric: true, operation: "set" as const },
  { name: "ThumbnailImage", value: "", operation: "set" as const }];
const reference = new Uint8Array(readFileSync(new URL("./fixtures/partial-mcu-rotated-reference.jpg", import.meta.url)));

function parts(input: Uint8Array) {
  const other: number[] = [255, 216];
  let exif = new Uint8Array(0);
  for (let position = 2; position < input.length;) {
    const marker = input[position + 1];
    if (marker === 218 || marker === 217) { other.push(...input.subarray(position)); break; }
    const end = position + 2 + input[position + 2]! * 256 + input[position + 3]!;
    if (marker === 225 && new TextDecoder().decode(input.subarray(position + 4, position + 10)) === "Exif\0\0") exif = input.slice(position + 10, end);
    else other.push(...input.subarray(position, end));
    position = end;
  }
  return { exif, other: new Uint8Array(other) };
}
function fixture(little: boolean): Uint8Array {
  const tiff = new Uint8Array(90), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  for (const [p, v] of [[2,42], [8,1], [10,0x0112], [12,3], [18,6], [26,3],
    [28,0x0103], [30,3], [36,6], [40,0x0201], [42,4], [52,0x0202], [54,4]]) view.setUint16(p!, v!, little);
  for (const [p, v] of [[4,8], [14,1], [22,26], [32,1], [44,1], [48,74], [56,1], [60,16]]) view.setUint32(p!, v!, little);
  tiff.set(new TextEncoder().encode("THUMBNAIL-SECRET"), 74);
  return new Uint8Array([255,216,255,225,0,98,69,120,105,102,0,0,...tiff,...jpegFrameScan]);
}
function verify(input: Uint8Array, output: Uint8Array) {
  assert.deepEqual(parts(output).other, parts(input).other, "ICC, tables, frames, and every scan byte remain exact");
  const tags = inspectJpeg(output, { signal: new AbortController().signal }).tags;
  assert.equal(tags.find(t => t.name === "Orientation")?.value, "1");
  assert.equal(tags.some(t => ["ThumbnailImage", "ThumbnailOffset", "ThumbnailLength"].includes(t.name)), false);
  const exif = parts(output).exif, view = new DataView(exif.buffer), little = exif[0] === 73;
  const root = view.getUint32(4, little), next = view.getUint32(root + 2 + view.getUint16(root, little) * 12, little);
  if (next) for (let i = 0; i < view.getUint16(next, little); i++) {
    assert.ok(![0x0201,0x0202].includes(view.getUint16(next + 2 + i * 12, little)), "thumbnail references removed");
  }
}
async function invoke(input: Uint8Array, options: Partial<EngineOptions> = {}, success = true) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/reference.jpg", input);
    const { signal = new AbortController().signal, ...limits } = options;
    let stderr = "";
    try {
      const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool",
        args: ["-overwrite_original", "-Orientation#=1", "-ThumbnailImage=", "/reference.jpg"],
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, success ? 0 : 1, stderr);
    } catch (error) { if (success || (!signal.aborted && !(error instanceof ResourceLimitError))) throw error; }
    const output = await readFuseFile(fs, "/reference.jpg");
    if (success) verify(input, output); else assert.deepEqual(output, input);
    return output;
  } finally { await fs.destroy(); }
}

test("combined JPEG cleanup preserves native rotated fixture and full ICC", async () => {
  const originalTags = inspectJpeg(reference, { signal: new AbortController().signal }).tags;
  const thumbnail = originalTags.find(t => t.name === "ThumbnailImage")!.raw;
  assert.equal(thumbnail.length, 4574);
  const output = await invoke(reference);
  assert.equal(inspectJpeg(output, { signal: new AbortController().signal }).tags.find(t => t.name === "Artist")?.value, "Artist KEEP");
  assert.equal(Buffer.from(parts(output).exif).includes(Buffer.from(thumbnail)), false, "thumbnail bytes actually removed");
  await invoke(output);
});
for (const little of [true, false]) {
  test(`thumbnail deletion ${little ? "LE" : "BE"}, preserving other IFD1 metadata`, async () => {
    const input = fixture(little), output = await invoke(input);
    assert.equal(Buffer.from(parts(output).exif).includes(Buffer.from("THUMBNAIL-SECRET")), false);
    assert.equal(inspectJpeg(output, { signal: new AbortController().signal }).tags.find(t => t.name === "Compression")?.value, "6");
    const sdk = editJpeg(input, assignments, { signal: new AbortController().signal });
    assert.deepEqual(sdk, output);
  });
  for (const [offset, value] of [[48, 0xffffffff], [60, 0xffffffff], [48, 8], [48, 0], [60, 0]]) {
    test(`malformed thumbnail ${little} ${offset}=${value} remains untouched`, async () => {
      const input = fixture(little);
      new DataView(input.buffer).setUint32(12 + offset!, value!, little);
      await invoke(input, {}, false);
    });
  }
}
test("thumbnail deletion without EXIF", async () => { await invoke(new Uint8Array([255,216,...jpegFrameScan])); });
for (const limit of ["maxInputBytes", "maxDecodedBytes", "maxRetainedBytes", "maxOutputBytes", "maxWork"] as const) {
  test(`thumbnail cleanup ${limit} failure is atomic`, async () => { await invoke(reference, { [limit]: 0 }, false); });
}
test("thumbnail cleanup cancellation is atomic", async () => {
  await invoke(reference, { signal: AbortSignal.abort(new Error("cancel cleanup")) }, false);
});

test("thumbnail cleanup stops during TIFF traversal without mutating input", () => {
  const input = fixture(true), before = input.slice(), controller = new AbortController();
  let checks = 0;
  const resources = new Resources({ signal: controller.signal }, () => {
    if (++checks === 16) controller.abort(new Error("cancel during edit"));
  });
  assert.throws(() => editJpeg(input, assignments, resources), /cancel during edit/);
  assert.deepEqual(input, before);
});
test("thumbnail replacement and shift remain unsupported", () => {
  for (const assignment of [{ name: "ThumbnailImage", value: "image", operation: "set" as const },
    { name: "ThumbnailImage", value: "", operation: "add" as const }]) {
    assert.throws(() => editJpeg(reference, [assignment], { signal: new AbortController().signal }), /only supports deletion/);
  }
});
