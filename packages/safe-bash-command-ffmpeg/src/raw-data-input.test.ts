import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 preserves all 4096 bytes for -f data -i /in -map 0 -c:d copy -f data /out.
const input = Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 256));

async function copy({ bytes = input, map = "0", codec = "-c:d", target = "/out", limits = {} }: {
  bytes?: Buffer; map?: string; codec?: string; target?: string; limits?: FfmpegCommandsOptions["limits"];
} = {}) {
  const volume = Volume.fromJSON({ "/in": bytes, "/out": "KEEP" });
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "data", "-i", "/in", "-map", map, codec, "copy", "-f", "data", target],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume, stdout: Buffer.concat(stdout) };
}

for (const [map, codec, target] of [["0", "-c:d", "/out"], ["0:d", "-codec:d", "pipe:1"], ["0:0", "-c", "/out"]] as const) {
  it(`copies raw data using ${map} and ${codec} to ${target}`, async () => {
    const { result, stderr, volume, stdout } = await copy({ map, codec, target });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(target === "pipe:1" ? stdout : volume.readFileSync("/out"), input);
  });
}

it("preserves a partial final data packet", async () => {
  const bytes = input.subarray(0, 2051);
  const { result, stderr, volume } = await copy({ bytes });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/out"), bytes);
});

it("reads large raw data inputs in bounded chunks", async () => {
  const bytes = Buffer.alloc(512 * 1024 + 17, 0xa5);
  const volume = Volume.fromJSON({ "/in": bytes });
  const reads: number[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-f", "data", "-i", "/in", "-map", "0", "-c:d", "copy", "-f", "data", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { if (path === "/in") reads.push(bytes.length); return bytes; }
  }));
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(reads.length > 1);
  assert.ok(reads.every(size => size <= 256 * 1024));
  assert.deepEqual(volume.readFileSync("/out"), bytes);
});

for (const limits of [{ maxInputBytes: 4095 }, { maxOutputBytes: 4095 }, { maxMemoryBytes: 4095 }, { maxSamplesPerTrack: 3 }, { maxStreams: 0 }]) {
  it(`enforces ${Object.keys(limits)[0]} before publishing raw data`, async () => {
    const { result, stderr, volume, stdout } = await copy({ limits });
    assert.equal(result.exitCode, 1, stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    assert.equal(stdout.length, 0);
  });
}

for (const remaining of [input.length - 1, input.length]) {
  it(`checks the final data allocation with ${remaining} bytes remaining`, async t => {
    const limits = { maxMemoryBytes: Infinity };
    const check = MediaBudgetTracker.prototype.checkOutputBytes;
    t.mock.method(MediaBudgetTracker.prototype, "checkOutputBytes", function (this: MediaBudgetTracker, bytes: number) {
      limits.maxMemoryBytes = this.getStats().currentMemoryBytes + remaining;
      check.call(this, bytes);
    });
    const { result, stderr, volume } = await copy({ limits });
    if (remaining < input.length) {
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("maxMemoryBytes"), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), input);
    }
  });
}

it("checks CPU while constructing data packets", async t => {
  const limits = { maxCpuMs: Infinity };
  const check = MediaBudgetTracker.prototype.checkSamples;
  t.mock.method(MediaBudgetTracker.prototype, "checkSamples", function (this: MediaBudgetTracker, count: number) {
    check.call(this, count);
    limits.maxCpuMs = -1;
  });
  const { result, stderr, volume } = await copy({ limits });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("maxCpuMs"), stderr);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});

it("cancels packet processing before publishing output and releases memory", async t => {
  const controller = new AbortController();
  const failure = new Error("data copy cancelled");
  const check = MediaBudgetTracker.prototype.checkSamples;
  t.mock.method(MediaBudgetTracker.prototype, "checkSamples", function (this: MediaBudgetTracker, count: number) {
    check.call(this, count);
    setImmediate(() => controller.abort(failure));
  });
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let reserved = 0;
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "data", "-i", "/in", "-map", "0", "-c:d", "copy", "-f", "data", "/out"],
    cwd: "/", env: {}, signal: controller.signal,
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), error => error === failure);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  assert.equal(reserved, 0);
});
