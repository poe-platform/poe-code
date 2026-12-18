import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPng, editPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
// Recorded ExifTool 13.59 PNG PhysicalPixel fields: 1000, 2000, meters (raw unit 1).
const input = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000970485973000003e8000007d001a5ed464c0000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));
const names = ["PixelsPerUnitX", "PixelsPerUnitY", "PixelUnits"];
function withDensity(data: Uint8Array): Uint8Array {
  return new Uint8Array(Buffer.concat([input.subarray(0, 33), pngChunk("pHYs", data), input.subarray(54)]));
}

test("PNG density fields retain unsigned values, raw bytes, offsets and unit conversion", () => {
  for (const [x, y, unit, label] of [[1000, 2000, 1, "meters"], [0, 0xffffffff, 0, "Unknown"], [0xffffffff, 0x80000000, 255, "Unknown (255)"]] as const) {
    const data = new Uint8Array(9), view = new DataView(data.buffer);
    view.setUint32(0, x); view.setUint32(4, y); data[8] = unit;
    const bytes = withDensity(data);
    const tags = inspectPng(bytes, { signal }).tags.filter(tag => tag.chunkType === "pHYs");
    assert.deepEqual(tags.map(tag => [tag.name, tag.value, tag.printValue, tag.offset, tag.group]), [
      ["PixelsPerUnitX", String(x), undefined, 41, "PNG-pHYs"],
      ["PixelsPerUnitY", String(y), undefined, 45, "PNG-pHYs"],
      ["PixelUnits", String(unit), label, 49, "PNG-pHYs"],
    ]);
    bytes.fill(0);
    assert.deepEqual(tags.map(tag => tag.raw), [data.slice(0, 4), data.slice(4, 8), data.slice(8)]);
  }
});

test("CLI and SDK expose density tags, numeric units, and per-tag numeric selectors", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", input);
  for (const [numeric, tags, expectedUnit] of [[false, names, "meters"], [true, names, 1], [false, [...names.slice(0, 2), "PixelUnits#"], 1]] as const) {
    const carrier = createExiftoolArguments({ files: ["a.png"], tags, numeric, format: "json" }, { signal });
    let stdout = "", stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args: carrier.args, argumentValues: carrier,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "a.png", PixelsPerUnitX: 1000, PixelsPerUnitY: 2000, PixelUnits: expectedUnit }]);
  }
  assert.equal(evalSyncExiftool(undefined, ["-s3", ...names.map(name => "-" + name), "a.png"], () => input), "1000\n2000\nmeters\n");
});

test("missing density stays absent and Title edits preserve the exact pHYs chunk", () => {
  const missing = new Uint8Array(Buffer.concat([input.subarray(0, 33), input.subarray(54)]));
  assert.equal(inspectPng(missing, { signal }).tags.some(tag => names.includes(tag.name)), false);
  const changed = editPng(input, [{ name: "Title", operation: "set", value: "水😀<&" }], { signal });
  assert.deepEqual(changed.subarray(33, 54), input.subarray(33, 54));
  assert.equal(inspectPng(changed, { signal }).tags.find(tag => tag.name === "Title")?.value, "水😀<&");
  assert.deepEqual(editPng(changed, [{ name: "all", operation: "set", value: "" }], { signal }), input);
});

test("PNG density rejects bad CRC, truncated extents and non-nine-byte payloads", () => {
  const corrupt = input.slice(); corrupt[41] = corrupt[41]! ^ 1;
  const truncated = input.slice(); new DataView(truncated.buffer).setUint32(33, input.length);
  for (const [bytes, message] of [[corrupt, /CRC/], [truncated, /truncated/],
    [withDensity(new Uint8Array(8)), /pHYs length/], [withDensity(new Uint8Array(10)), /pHYs length/]] as const) {
    assert.throws(() => inspectPng(bytes, { signal }), message);
    assert.throws(() => editPng(bytes, [{ name: "Title", operation: "set", value: "new" }], { signal }), message);
  }
});

test("density parsing and encoded Title edits respect finite budgets and cancellation", () => {
  const resources = new Resources({ signal });
  inspectPng(input, resources);
  for (const [limit, usage] of [["maxWork", "work"], ["maxDecodedBytes", "decoded"], ["maxRetainedBytes", "retained"]] as const) {
    assert.throws(() => inspectPng(input, { signal, [limit]: resources.usage[usage] - 1 }), /budget exceeded/);
  }
  const assignments = [{ name: "Title", operation: "set" as const, value: "水😀<&" }];
  const edited = editPng(input, assignments, { signal });
  assert.throws(() => editPng(input, assignments, { signal, maxOutputBytes: edited.length - 1 }), /output budget/);
  const reason = new Error("cancel density");
  assert.throws(() => inspectPng(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.throws(() => editPng(input, assignments, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
