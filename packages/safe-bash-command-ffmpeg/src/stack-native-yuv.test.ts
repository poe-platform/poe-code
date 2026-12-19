import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const layouts = [
  { filter: "hstack=inputs=2", sizes: [[8, 6], [4, 6]], positions: [[0, 0], [8, 0]], width: 12, height: 6 },
  { filter: "vstack=inputs=2", sizes: [[8, 6], [8, 4]], positions: [[0, 0], [0, 6]], width: 8, height: 10 },
  { filter: "xstack=layout=0_0|w0+2_2:fill=red", sizes: [[8, 6], [4, 4]], positions: [[0, 0], [10, 2]], width: 14, height: 6 }
] as const;

const cases = layouts.flatMap(layout => [
  ...[0, 1].flatMap(shortest => [[3, 2], [2, 3]].map(lengths => ({ layout, shortest, lengths, format: "yuv444p" }))),
  { layout, shortest: 0, lengths: [3, 2], format: "rgb24" }
]);
for (const { layout, shortest, lengths, format } of cases) {
  it(`${layout.filter} keeps exact ${format} samples and timing for ${lengths}, shortest=${shortest}`, async () => {
    const inputs = layout.sizes.map(([width, height], input) => Buffer.from(
      Array.from({ length: width * height * 3 * lengths[input]! }, (_, i) =>
        (13 * i + Math.floor(i / 11) + input * 49) % 256)));
    const count = shortest ? 2 : 3;
    // Direct plane placement is the vf_stack contract, including out-of-range YUV samples.
    // FFmpeg's limited-range BT.601 red fill is Y=81, U=90, V=240.
    const expected = Array.from({ length: count }, (_, frame) => Buffer.from(
      Array.from({ length: layout.width * layout.height * 3 }, (_, offset) => {
        const plane = format === "rgb24" ? offset % 3 : Math.floor(offset / (layout.width * layout.height));
        const pixel = format === "rgb24" ? Math.floor(offset / 3) : offset;
        const x = pixel % layout.width;
        const y = Math.floor(pixel / layout.width) % layout.height;
        for (const [input, [px, py]] of layout.positions.entries()) {
          const [width, height] = layout.sizes[input]!;
          if (x >= px && x < px + width && y >= py && y < py + height) {
            const index = Math.min(frame, lengths[input]! - 1);
            const position = (y - py) * width + x - px;
            return inputs[input]![format === "rgb24" ? (index * width * height + position) * 3 + plane
              : (index * 3 + plane) * width * height + position]!;
          }
        }
        return (format === "rgb24" ? [255, 0, 0] : [81, 90, 240])[plane]!;
      })));
    const volume = Volume.fromJSON({ "/a": inputs[0]!, "/b": inputs[1]! });
    let stderr = "";
    for (const outputFormat of ["rawvideo", "framehash"]) {
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args: ["-v", "error", "-y", ...["/a", "/b"].flatMap((path, input) => [
          "-f", "rawvideo", "-pixel_format", format, "-video_size", layout.sizes[input]!.join("x"),
          "-framerate", "4", "-i", path
        ]), "-filter_complex", `[0:v][1:v]${layout.filter}:shortest=${shortest}[o]`, "-map", "[o]",
        "-vsync", "0", "-pix_fmt", format, "-f", outputFormat, `/out.${outputFormat}`],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      if (outputFormat === "rawvideo") assert.deepEqual(volume.readFileSync(`/out.${outputFormat}`), Buffer.concat(expected));
      else {
        const lines = volume.readFileSync(`/out.${outputFormat}`, "utf8").toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/4"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
          expected.map((frame, index) => ["0", String(index), String(index), "1", String(frame.length),
            createHash("sha256").update(frame).digest("hex")]));
      }
    }
    assert.deepEqual(volume.readFileSync("/a"), inputs[0]);
    assert.deepEqual(volume.readFileSync("/b"), inputs[1]);
  });
}

async function limitedStack(maxMemoryBytes: number, rejectDuringCopy = false) {
  const volume = Volume.fromJSON({ "/a": Buffer.alloc(144, 128), "/b": Buffer.alloc(144, 128), "/out": "KEEP" });
  let stderr = "";
  let reserved = 0;
  let copyChecks = 0;
  const reason = new Error("stack copy budget exhausted");
  const execution = executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes } }), {
    command: "ffmpeg", args: ["-y", "-v", "error", ...["/a", "/b"].flatMap(path => [
      "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "8x6", "-i", path
    ]), "-filter_complex", "[0:v][1:v]hstack[o]", "-map", "[o]", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } },
    checkBudget() {
      // Two input byte buffers and previews (672), plus the joined preview (384)
      // and retained planes (288). Reject while native output is being copied.
      if (rejectDuringCopy && reserved >= 1344 && ++copyChecks === 2) throw reason;
    }
  }, volume);
  if (rejectDuringCopy) await assert.rejects(execution, error => error === reason);
  else assert.equal((await execution).exitCode, maxMemoryBytes < 1344 ? 1 : 0, stderr);
  assert.equal(reserved, 0, "release caller memory reservations on success and failure");
  return { volume, stderr };
}

it("counts retained planes alongside input and output previews before allocating them", async () => {
  const denied = await limitedStack(1200);
  assert.match(denied.stderr, /maxMemoryBytes/);
  assert.equal(denied.volume.readFileSync("/out", "utf8"), "KEEP");
  const admitted = await limitedStack(1344);
  assert.deepEqual(admitted.volume.readFileSync("/out"), Buffer.alloc(288, 128));
});

it("checks the caller budget during plane copies and preserves existing output on rejection", async () => {
  const denied = await limitedStack(1344, true);
  assert.equal(denied.volume.readFileSync("/out", "utf8"), "KEEP");
  assert.equal(denied.stderr, "");
});
