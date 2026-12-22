import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import sharp from "sharp";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(output: string[], fps = 4, frames = 3, options: Parameters<typeof createFfmpegCommand>[0] = {}, signal = new AbortController().signal) {
  const volume = new Volume();
  const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
  volume.writeFileSync("/in", Uint8Array.from({ length: frames * 8 * 8 * 4 }, (_, i) => colors[Math.floor(i / 256)]![i % 4]!));
  const errors: Uint8Array[] = [], stdout: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x8", "-framerate", String(fps),
      "-i", "/in", "-fps_mode", "passthrough", "-c:v", "libwebp_anim", ...output],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes); } },
    stderr: { async write(bytes) { errors.push(bytes); } }
  }, volume);
  return { result, volume, stderr: Buffer.concat(errors).toString(), stdout: Buffer.concat(stdout) };
}

function chunks(bytes: Buffer) {
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
  const chunks: { name: string; data: Buffer }[] = [];
  let at = 12;
  while (at < bytes.length) {
    const length = bytes.readUInt32LE(at + 4);
    assert.ok(at + 8 + length <= bytes.length);
    chunks.push({ name: bytes.toString("ascii", at, at + 4), data: bytes.subarray(at + 8, at + 8 + length) });
    at += 8 + length + (length & 1);
  }
  assert.equal(at, bytes.length);
  return chunks;
}

// Recorded FFmpeg 7.0.2 structure: three 8x8 red/green/blue RGBA frames.
for (const explicit of [false, true]) {
  for (const fps of [4, 7]) {
    for (const loop of [undefined, 0, 2]) {
      it(`writes one WebP animation: explicit=${explicit}, fps=${fps}, loop=${loop ?? "default"}`, async () => {
        const { result, volume, stderr } = await render([
          ...(explicit ? ["-f", "webp"] : []), ...(loop === undefined ? [] : ["-loop", String(loop)]), "/out.webp"
        ], fps);
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readdirSync("/"), ["in", "out.webp"]);
        const riff = chunks(volume.readFileSync("/out.webp") as Buffer);
        assert.ok(riff.find(chunk => chunk.name === "VP8X")!.data[0]! & 2);
        assert.equal(riff.find(chunk => chunk.name === "ANIM")!.data.readUInt16LE(4), loop ?? 1);
        assert.deepEqual(riff.filter(chunk => chunk.name === "ANMF").map(chunk => chunk.data.readUIntLE(12, 3)),
          fps === 4 ? [250, 250, 250] : [142, 143, 142]);
      });
    }
  }
}

it("keeps a single libwebp_anim frame as a still WebP", async () => {
  const { result, volume, stderr } = await render(["/out.webp"], 4, 1);
  assert.equal(result.exitCode, 0, stderr);
  const riff = chunks(volume.readFileSync("/out.webp") as Buffer);
  assert.ok(riff.some(chunk => chunk.name === "VP8L" || chunk.name === "VP8 "));
  assert.ok(riff.every(chunk => chunk.name !== "ANIM" && chunk.name !== "ANMF"));
});

it("writes a complete WebP animation to stdout", async () => {
  const { result, stdout, stderr } = await render(["-f", "webp", "pipe:1"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(chunks(stdout).filter(chunk => chunk.name === "ANMF").length, 3);
});

it("honors the animation frame limit", async () => {
  const { result, volume, stderr } = await render(["-frames:v", "2", "/out.webp"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(chunks(volume.readFileSync("/out.webp") as Buffer).filter(chunk => chunk.name === "ANMF").length, 2);
});

it("preserves all three frame colors and dimensions", async () => {
  const { result, volume, stderr } = await render(["/out.webp"]);
  assert.equal(result.exitCode, 0, stderr);
  const { data, info } = await sharp(volume.readFileSync("/out.webp") as Buffer, { animated: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 8);
  assert.equal(info.height, 24);
  assert.deepEqual(data, volume.readFileSync("/in"));
});

it("keeps output frame-rate conversion before animation encoding", async () => {
  const { result, volume, stderr } = await render(["-fps_mode", "cfr", "-r", "8", "/out.webp"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(chunks(volume.readFileSync("/out.webp") as Buffer).filter(chunk => chunk.name === "ANMF")
    .map(chunk => chunk.data.readUIntLE(12, 3)), [125, 125, 125, 125, 125, 125]);
});

it("declines synchronous animation encoding before writing individual images", () => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(8 * 8 * 4 * 3, 255) });
  assert.equal(evalSyncFfmpeg(["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x8", "-i", "/in",
    "-c:v", "libwebp_anim", "/out%d.webp"], undefined,
  path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
  () => assert.fail("synchronous animation must fall back before writing")), undefined);
});

it("does not publish a partial animation when the output budget is exceeded", async () => {
  const { result, volume } = await render(["/out.webp"], 4, 3, { limits: { maxOutputBytes: 64 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(volume.existsSync("/out.webp"), false);
});

it("bounds animation storage and releases it after failure", async t => {
  let getStats: MediaBudgetTracker["getStats"] | undefined;
  const allocate = MediaBudgetTracker.prototype.allocateMemory;
  t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
    getStats = this.getStats.bind(this);
    return allocate.call(this, bytes);
  });
  const success = await render(["/out.webp"]);
  assert.equal(success.result.exitCode, 0, success.stderr);
  assert.ok(getStats);
  const peak = getStats().peakMemoryBytes;
  assert.equal(getStats().currentMemoryBytes, 0);
  const failure = await render(["/out.webp"], 4, 3, { limits: { maxMemoryBytes: peak - 1 } });
  assert.notEqual(failure.result.exitCode, 0);
  assert.match(failure.stderr, /maxMemoryBytes/);
  assert.equal(failure.volume.existsSync("/out.webp"), false);
  assert.equal(getStats().currentMemoryBytes, 0);
});

it("honors cancellation during animation storage and releases reservations", async t => {
  const controller = new AbortController();
  const reason = new DOMException("cancel animation", "AbortError");
  let getStats: MediaBudgetTracker["getStats"] | undefined;
  const allocate = MediaBudgetTracker.prototype.allocateMemory;
  t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
    getStats = this.getStats.bind(this);
    allocate.call(this, bytes);
    // Every selected frame reserves its RGBA stack space and frame metadata.
    if (bytes === 8 * 8 * 4 + 128) controller.abort(reason);
  });
  await assert.rejects(render(["/out.webp"], 4, 3, {}, controller.signal), error => error === reason);
  assert.equal(getStats?.().currentMemoryBytes, 0);
});
