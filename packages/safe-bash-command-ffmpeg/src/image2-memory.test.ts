import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage } from "@poe-code/image-ast/portable";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const originalPng = Buffer.from("89504e470d0a1a0a0000000d49484452000000030000000208020000001216f14d0000001c49444154789c6360b0ad928f996957bd834138a0d7287f4d60df69003ce30724ee3b112b0000000049454e44ae426082", "hex");
const originalPixels = Uint8Array.of(0, 61, 122, 255, 31, 92, 153, 255, 62, 123, 184, 255,
  19, 80, 141, 255, 50, 111, 172, 255, 81, 142, 203, 255);

const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000080000000808020000004b6d29dc0000001149444154789c63606462c68a18869604009648018173ad4f580000000049454e44ae426082", "hex");
const pixels = Uint8Array.from({ length: 8 * 8 * 4 }, (_, i) => [1, 2, 3, 255][i % 4]!);

async function run(limits: FfmpegCommandsOptions["limits"], count = 1, bytes = png,
  reserve?: (bytes: number) => () => void) {
  const volume = Volume.fromJSON(Object.fromEntries(Array.from({ length: count }, (_, i) => [`/in0${i + 7}.png`, bytes])));
  let stderr = "";
  let metrics: ReturnType<MediaBudgetTracker["getStats"]> | undefined;
  const result = await executeWithVolume(createFfmpegCommand({ limits, onMetrics(stats) { metrics = stats; } }), {
    command: "ffmpeg", args: ["-v", "info", "-start_number", "7", "-framerate", "5/2", "-i", "/in%02d.png",
      "-frames:v", String(count), "-vf", "showinfo", "-fps_mode", "passthrough", "-pix_fmt", "rgb24",
      "-start_number", "21", "/out%03d.png"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    ...(reserve ? { memoryBudget: { reserve } } : {}),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, volume, stderr, metrics };
}

for (const maxMemoryBytes of [1, png.length + pixels.length - 1, png.length + pixels.length]) {
  it(`admits retained PNG pixels within ${maxMemoryBytes} bytes`, async t => {
    let getStats: MediaBudgetTracker["getStats"] | undefined;
    const allocate = MediaBudgetTracker.prototype.allocateMemory;
    t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
      getStats ??= this.getStats.bind(this);
      return allocate.call(this, bytes);
    });
    let reserved = 0;
    const result = await run({ maxMemoryBytes }, 1, png, bytes => {
      reserved += bytes;
      return () => { reserved -= bytes; };
    });
    if (maxMemoryBytes < png.length + pixels.length) {
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /maxMemoryBytes/);
      assert.deepEqual(result.volume.readdirSync("/"), ["in07.png"]);
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.volume.readdirSync("/"), ["in07.png", "out021.png"]);
      const image = decodeImage(result.volume.readFileSync("/out021.png") as Buffer);
      assert.deepEqual([image.width, image.height], [8, 8]);
      assert.deepEqual(image.data, pixels);
      assert.equal(result.metrics?.decodedFrames, 1);
      assert.equal(result.metrics?.currentMemoryBytes, png.length + pixels.length);
      assert.equal(result.metrics?.peakMemoryBytes, png.length + pixels.length);
    }
    assert.ok(getStats, "PNG pixels must use the command's memory tracker");
    assert.equal(getStats().currentMemoryBytes, 0);
    assert.equal(reserved, 0);
  });
}

it("charges all retained PNG frames cumulatively", async () => {
  const rejected = await run({ maxMemoryBytes: (png.length + pixels.length) * 2 - 1 }, 2);
  assert.equal(rejected.exitCode, 1);
  assert.match(rejected.stderr, /maxMemoryBytes/);
  assert.deepEqual(rejected.volume.readdirSync("/"), ["in07.png", "in08.png"]);
  const accepted = await run({ maxMemoryBytes: (png.length + pixels.length) * 2 }, 2);
  assert.equal(accepted.exitCode, 0, accepted.stderr);
  assert.equal(accepted.metrics?.decodedFrames, 2);
  assert.equal(accepted.metrics?.peakMemoryBytes, (png.length + pixels.length) * 2);
  for (const name of ["out021.png", "out022.png"]) {
    assert.deepEqual(decodeImage(accepted.volume.readFileSync(`/${name}`) as Buffer).data, pixels);
  }
});

it("rejects memory before decoding PNG pixels", async () => {
  // Corrupt IDAT while leaving the header intact: decoding would report its CRC.
  const corrupt = Buffer.from(png);
  corrupt[45] = corrupt[45]! ^ 1;
  const result = await run({ maxMemoryBytes: png.length + pixels.length - 1 }, 1, corrupt);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxMemoryBytes/);
  assert.equal(result.volume.existsSync("/out021.png"), false);
});

for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 5 }, { maxInputBytes: png.length - 1 }, { maxOutputBytes: 1 }]) {
  it(`preserves PNG ${Object.keys(limits)[0]} admission`, async () => {
    const result = await run(limits);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /maxFrames|maxPixelsPerFrame|EFBIG|maxOutputBytes/);
    assert.equal(result.volume.existsSync("/out021.png"), false);
  });
}

it("releases PNG reservations when cancellation interrupts pixel admission", async () => {
  const reason = new DOMException("cancel PNG decode", "AbortError");
  let reserved = 0;
  await assert.rejects(run({}, 1, png, bytes => {
    if (bytes > png.length) throw reason;
    reserved += bytes;
    return () => { reserved -= bytes; };
  }), error => error === reason);
  assert.equal(reserved, 0);
});

it("cleans up retained PNG storage after a decode error", async t => {
  let getStats: MediaBudgetTracker["getStats"] | undefined;
  const allocate = MediaBudgetTracker.prototype.allocateMemory;
  t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
    getStats ??= this.getStats.bind(this);
    return allocate.call(this, bytes);
  });
  const corrupt = Buffer.from(png);
  corrupt[45] = corrupt[45]! ^ 1;
  const result = await run({ maxMemoryBytes: png.length + pixels.length }, 1, corrupt);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /CRC mismatch/);
  assert.equal(result.volume.existsSync("/out021.png"), false);
  assert.equal(getStats?.().currentMemoryBytes, 0);
});

it("preserves the original 3x2 pixels, filename and frame count", async () => {
  const result = await run({ maxMemoryBytes: 1024 }, 1, originalPng);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readdirSync("/"), ["in07.png", "out021.png"]);
  assert.deepEqual(decodeImage(result.volume.readFileSync("/out021.png") as Buffer).data, originalPixels);
  assert.equal(result.metrics?.decodedFrames, 1);
  assert.equal(result.metrics?.currentMemoryBytes, originalPng.length + originalPixels.length);
});
