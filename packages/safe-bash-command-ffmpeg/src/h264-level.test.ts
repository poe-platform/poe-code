import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(args: string[], options?: Parameters<typeof createFfmpegCommand>[0]) {
  const input = Buffer.concat(Array.from({ length: 8 }, (_, i) => Buffer.concat([Buffer.alloc(1024, 16 + 12 * i), Buffer.alloc(512, 128)])));
  const volume = Volume.fromJSON({ "/in": input, "/out.mp4": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "32x32", "-framerate", "4", "-i", "/in", ...args],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, volume };
}

for (const codec of ["libx264", "h264"]) {
  it(`sets ${codec} level in avcC and SPS independently for each output`, async () => {
    const result = await run(["-c:v", codec, "-level:v", "3.0", "/out.mp4", "-c:v", codec, "-level:v", "4.1", "/high.mp4", "-c:v", codec, "-preset", "medium", "/default.mp4"]);
    assert.equal(result.exitCode, 0, result.stderr);
    for (const [path, level] of [["/out.mp4", 30], ["/high.mp4", 41], ["/default.mp4", 10]] as const) {
      const track = parseMp4(result.volume.readFileSync(path) as Buffer, { decodeFrames: true }).tracks[0]!;
      assert.equal(track.samples.length, 8);
      assert.equal(track.decodedVideoFrames!.length, 8);
      const config = track.codecDescriptions[0]!.avcC!;
      assert.equal(config.levelIdc, level);
      assert.equal(config.sps[0]![3], level);
    }
  });
}

it("rejects unknown H.264 levels without replacing output", async () => {
  for (const level of ["bogus", "3.7", "0", "7.0", "3.01", "", "NaN"]) {
    const result = await run(["-c:v", "libx264", "-level:v", level, "/out.mp4"]);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /level/i);
    assert.equal(result.volume.readFileSync("/out.mp4", "utf8"), "KEEP");
  }
});

it("retains resource and feature limits when setting H.264 level", async () => {
  for (const options of [{ features: { videoTranscode: false } }, { limits: { maxMemoryBytes: 10000 } }, { limits: { maxFrames: 2 } }]) {
    const result = await run(["-c:v", "h264", "-level:v", "3.0", "/out.mp4"], options);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.volume.readFileSync("/out.mp4", "utf8"), "KEEP");
  }
});

it("retains the CPU budget when setting H.264 level", async () => {
  await assert.rejects(() => run(["-c:v", "h264", "-level:v", "3.0", "/out.mp4"], { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});
