import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(input: Buffer, format: string, filter: string, options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "4x4", "-framerate", "4", "-i", "/in", "-vf", `${filter},showinfo`,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { result, stderr, volume };
}

// FFmpeg 5.1.4 WASM: two uniform 4x4 gray16le frames containing 0x6543.
const input = Buffer.from("4365".repeat(32), "hex");
for (const format of ["gray16le", "gray16be"]) {
  const source = format === "gray16le" ? input : Buffer.from(input).swap16();
  for (const [width, height] of [[2, 2], [8, 6]] as const) {
    it(`neighbor scale retains both bytes of ${format} in two ${width}x${height} frames`, async () => {
      const { result, stderr, volume } = await run(source, format, `scale=${width}:${height}:flags=neighbor`);
      assert.equal(result.exitCode, 0, stderr);
      const expected = Buffer.from((format === "gray16le" ? "4365" : "6543").repeat(2 * width * height), "hex");
      assert.deepEqual(volume.readFileSync("/out"), expected);
      assert.match(stderr, /n:0 pts:0 pts_time:0 duration:1 duration_time:0.25/);
      assert.match(stderr, /n:1 pts:1 pts_time:0.25 duration:1 duration_time:0.25/);
    });
  }

  // Source-qualified FFmpeg 16.16 point coordinates, including 4 -> 3 rounding.
  for (const [columns, rows] of [
    [[1, 3], [1, 3]],
    [[0, 0, 1, 1, 2, 2, 3, 3], [0, 1, 1, 2, 3, 3]],
    [[0, 1, 3], [0, 1, 2, 2, 3]]
  ] as const) {
    it(`neighbor scale preserves distinct ${format} samples in ${columns.length}x${rows.length} frames`, async () => {
      const source = Buffer.alloc(64);
      for (let i = 0; i < 32; i++) {
        if (format === "gray16le") source.writeUInt16LE(0x1234 + i * 317, i * 2);
        else source.writeUInt16BE(0x1234 + i * 317, i * 2);
      }
      const { result, stderr, volume } = await run(source, format, `scale=${columns.length}:${rows.length}:flags=neighbor`);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), Buffer.concat([0, 1].flatMap(frame => rows.flatMap(y =>
        columns.map(x => source.subarray((frame * 16 + y * 4 + x) * 2, (frame * 16 + y * 4 + x + 1) * 2))))));
    });
  }
}

it("neighbor scale does not restore stale samples after an RGBA filter", async () => {
  const { result, stderr, volume } = await run(input, "gray16le", "format=rgba,negate,scale=2:2:flags=neighbor");
  assert.equal(result.exitCode, 0, stderr);
  const control = await run(input, "gray16le", "format=rgba,negate,crop=2:2");
  assert.equal(control.result.exitCode, 0, control.stderr);
  assert.deepEqual(volume.readFileSync("/out"), control.volume.readFileSync("/out"));
});

it("neighbor scale rejects output dimensions exceeding the pixel limit", async () => {
  const { result, stderr, volume } = await run(input, "gray16le", "scale=8:6:flags=neighbor", { limits: { maxPixelsPerFrame: 32 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxPixelsPerFrame/);
  assert.equal(volume.existsSync("/out"), false);
});

it("neighbor scale retains updated samples through consecutive native filters", async () => {
  const { result, stderr, volume } = await run(input, "gray16le", "negate,scale=8:6:flags=neighbor,scale=2:2:flags=neighbor");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/out"), Buffer.from("bc9a".repeat(8), "hex"));
});
