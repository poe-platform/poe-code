import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createCommandArguments } from "safe-bash-contracts";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const sheet = Buffer.from("437dc10f67c935ab2bb549e78f41fdc3936d513f3739455b7ba5d9175fb10d73e35de16f07a9550bcb9569472f211d23334d719fd71965bb1b85f977ff912dd3", "hex");

async function run(input: Buffer, format: string, filter: string, complex = false) {
  const volume = Volume.fromJSON({ "/in": input });
  const argumentValues = createCommandArguments([
    "-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
    "-video_size", "4x4", "-framerate", "1", "-i", "/in",
    ...(complex ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
    "-pix_fmt", format, "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"
  ]);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: argumentValues.args, argumentValues,
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(volume.readFileSync("/in"), input);
  return volume.readFileSync("/out");
}

// FFmpeg 5.1.4 WASM, also checked against n7.0.2 vf_untile.c plane copies.
const expected = "437d67c9936d3739e35d07a9334dd719c10f35ab513f455be16f550b719f65bb2bb58f417ba55fb1cb952f211b85ff9149e7fdc3d9170d7369471d23f9772dd3";
// Each cell lists its sample positions in a full-resolution 4x4 plane.
const layouts = [
  ["2x2", [[0, 1, 4, 5], [2, 3, 6, 7], [8, 9, 12, 13], [10, 11, 14, 15]]],
  ["1x2", [[0, 1, 2, 3, 4, 5, 6, 7], [8, 9, 10, 11, 12, 13, 14, 15]]],
  ["2x1", [[0, 1, 4, 5, 8, 9, 12, 13], [2, 3, 6, 7, 10, 11, 14, 15]]]
] as const;

for (const [layout, cells] of layouts) {
  const bytes = Buffer.from(cells.flatMap(cell => [0, 16, 32, 48].flatMap(offset =>
    cell.map(index => sheet[offset + index]!))));
  if (layout === "2x2") assert.equal(bytes.toString("hex"), expected);
  for (const complex of [false, true]) {
    it(`preserves all YUVA444P planes with ${layout} (complex=${complex})`, async () => {
      assert.deepEqual(await run(sheet, "yuva444p", `untile=layout=${layout}`, complex), bytes);
    });
  }
}

for (const format of ["yuva444p", "gbrap", "yuv444p10le"]) {
  const sampleBytes = format === "yuv444p10le" ? 2 : 1;
  const input = sampleBytes === 1 ? sheet : Buffer.alloc(96);
  if (sampleBytes === 2) for (let i = 0; i < 48; i++) input.writeUInt16LE(sheet[i]! * 4 + i % 4, i * 2);
  it(`preserves same-format ${format} null output`, async () => {
    assert.deepEqual(await run(input, format, "null"), input);
  });
  if (format !== "yuva444p") it(`preserves the ${format} untile control`, async () => {
    const bytes = Buffer.concat(layouts[0][1].flatMap(cell =>
      (sampleBytes === 1 ? [0, 16, 32, 48] : [0, 16, 32]).flatMap(offset =>
        cell.map(index => input.subarray((offset + index) * sampleBytes, (offset + index + 1) * sampleBytes)))));
    assert.deepEqual(await run(input, format, "untile=2x2"), bytes);
  });
}

it("does not restore stale YUVA444P samples after RGB filtering", async () => {
  assert.deepEqual(await run(sheet, "yuva444p", "format=rgba,negate,untile=1x1"),
    await run(sheet, "yuva444p", "format=rgba,negate"));
});
