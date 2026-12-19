import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPng, editPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
// ExifTool 13.59 PNG PrimaryChromaticities: unsigned big-endian words / 100000.
const expected = { WhitePointX: 0.3127, WhitePointY: 0.329, RedX: 0.64, RedY: 0.33, GreenX: 0.3, GreenY: 0.6, BlueX: 0.15, BlueY: 0.06 };
const names = Object.keys(expected);
const chromaticities = new Uint8Array(32);
Object.values(expected).forEach((value, index) => new DataView(chromaticities.buffer).setUint32(index * 4, Math.round(value * 100000)));

function png(data: Uint8Array = chromaticities, color = 6, interlace = 0): Uint8Array {
  const header = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, color, 0, 0, interlace]);
  return new Uint8Array(Buffer.concat([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header),
    pngChunk("cHRM", data),
    ...(color === 3 ? [pngChunk("PLTE", new Uint8Array(3))] : []),
    pngChunk("IDAT", deflateSync(new Uint8Array(color === 3 ? 2 : 5))), pngChunk("IEND", new Uint8Array()),
  ]));
}

test("PNG chromaticities are exact selected JSON numbers with and without -n", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [color, interlace] of [[3, 0], [6, 1]] as const) {
      const input = png(chromaticities, color, interlace);
      await writeFuseFile(fs, "/a.png", input);
      for (const numeric of [false, true]) {
        for (const name of names) {
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool",
            args: ["-j", ...(numeric ? ["-n"] : []), "-" + name, "/a.png"],
            fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "/a.png", [name]: expected[name as keyof typeof expected] }]);
        }
      }
    }
    const carrier = createExiftoolArguments({ files: ["/a.png"], tags: names, format: "json" }, { signal });
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => png())!), [{ SourceFile: "/a.png", ...expected }]);
  } finally { await fs.destroy(); }
});

test("PNG chromaticities preserve unsigned words, owned raw bytes and field offsets", () => {
  const data = chromaticities.slice();
  new DataView(data.buffer).setUint32(0, 0xffffffff);
  new DataView(data.buffer).setUint32(4, 0x80000000);
  new DataView(data.buffer).setUint32(8, 0);
  const input = png(data);
  const tags = inspectPng(input, { signal }).tags.filter(tag => tag.chunkType === "cHRM");
  assert.deepEqual(tags.map(tag => [tag.name, tag.value, tag.offset, tag.group]), names.map((name, index) => [
    name, String(new DataView(data.buffer).getUint32(index * 4) / 100000), 41 + index * 4, "PNG-cHRM",
  ]));
  input.fill(0);
  assert.deepEqual(tags.map(tag => tag.raw), names.map((_, index) => data.slice(index * 4, index * 4 + 4)));
});

test("missing cHRM produces no coordinates and text edits retain the rendering chunk", () => {
  const input = png();
  const missing = new Uint8Array(Buffer.concat([input.subarray(0, 33), input.subarray(77)]));
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", ...names.map(name => "-" + name), "/a.png"], () => missing)!), [{ SourceFile: "/a.png" }]);
  const edited = editPng(input, [{ name: "Title", operation: "set", value: "color" }], { signal });
  assert.deepEqual(edited.subarray(33, 77), input.subarray(33, 77));
  assert.deepEqual(editPng(edited, [{ name: "all", operation: "set", value: "" }], { signal }), input);
});

test("PNG chromaticities reject invalid chunks and respect metadata budgets", () => {
  const input = png();
  const corrupt = input.slice(); corrupt[41] = corrupt[41]! ^ 1;
  const truncated = input.slice(); new DataView(truncated.buffer).setUint32(33, input.length);
  for (const [bytes, message] of [[corrupt, /CRC/], [truncated, /truncated/],
    [png(new Uint8Array(31)), /cHRM length/], [png(new Uint8Array(33)), /cHRM length/]] as const) {
    assert.throws(() => inspectPng(bytes, { signal }), message);
  }
  const resources = new Resources({ signal });
  inspectPng(input, resources);
  for (const [limit, usage] of [["maxWork", "work"], ["maxDecodedBytes", "decoded"], ["maxRetainedBytes", "retained"]] as const) {
    assert.throws(() => inspectPng(input, { signal, [limit]: resources.usage[usage] - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel chromaticities");
  assert.throws(() => inspectPng(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
