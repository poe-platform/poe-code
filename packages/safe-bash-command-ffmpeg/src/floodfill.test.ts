import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFloodfill } from "./floodfill.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete output hashes recorded with FFmpeg 7.0.2. Each input repeats one frame.
const cases = JSON.parse(readFileSync(new URL("./fixtures/floodfill.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; frames: number; frameHex: string; sha256: string;
}[];
for (const fixture of cases) {
  it(`matches recorded floodfill ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.frameHex.repeat(fixture.frames), "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(createHash("sha256").update(volume.readFileSync("/out") as Buffer).digest("hex"), fixture.sha256);
  });
}

it("preserves sample depth, disconnected regions, frame timing, and source storage", async () => {
  for (const [format, pixelFormat] of [[8, "gray"], [29, "gray16be"], [30, "gray16le"]] as const) {
    const values = format === 8 ? [22, 22, 88, 22, 88, 22] : [257, 257, 258, 257, 258, 257];
    const data = Uint8Array.from(values.flatMap(value => [value >> (format === 8 ? 0 : 8), value >> (format === 8 ? 0 : 8), value >> (format === 8 ? 0 : 8), 255]));
    const pixels = new Uint8Array(values.length * (format === 8 ? 1 : 2));
    const view = new DataView(pixels.buffer);
    values.forEach((value, i) => format === 8 ? view.setUint8(i, value) : view.setUint16(i * 2, value, format === 30));
    const frame = { width: 3, height: 2, data, ptsSeconds: 1.75, durationSeconds: 0.25, keyframe: false,
      native: { width: 3, height: 2, rgba: data, pixels, format, colorspace: 5, fullRange: 1 } };
    const before = structuredClone(frame);
    const budget = new MediaBudgetTracker();
    const output = await createFloodfill("s0=-1:d0=110", pixelFormat, budget)(frame, 0);
    const result = new DataView(output.native!.pixels.buffer);
    assert.deepEqual(values.map((_, i) => format === 8 ? result.getUint8(i) : result.getUint16(i * 2, format === 30)),
      [110, 110, values[2], 110, values[4], values[5]]);
    assert.equal(output.native?.rgba, output.data);
    assert.equal(output.native?.format, format);
    assert.equal(output.ptsSeconds, frame.ptsSeconds);
    assert.equal(output.durationSeconds, frame.durationSeconds);
    assert.equal(output.keyframe, frame.keyframe);
    assert.deepEqual(frame, before);
    const retained = data.byteLength + pixels.byteLength;
    assert.equal(budget.getStats().currentMemoryBytes, retained);
    const peak = budget.getStats().peakMemoryBytes;
    await assert.rejects(createFloodfill("s0=-1:d0=110", pixelFormat, new MediaBudgetTracker({ maxMemoryBytes: peak - 1 }))(frame, 0), /maxMemoryBytes/);
    await assert.rejects(createFloodfill("s0=-1:d0=110", pixelFormat, new MediaBudgetTracker({ maxPixelsPerFrame: 5 }))(frame, 0), /maxPixelsPerFrame/);
  }
});

it("supports explicit sources, positional options, no-ops, byte truncation, and timeline bypass", async () => {
  const data = Uint8Array.of(22, 22, 22, 255, 22, 22, 22, 255, 88, 88, 88, 255, 22, 22, 22, 255);
  const frame = { width: 2, height: 2, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  for (const [options, expected] of [
    ["s0=22:d0=110", [110, 110, 88, 110]],
    ["0:0:22:0:0:0:110", [110, 110, 88, 110]],
    ["x=0:y=1:s0=-1:d0=110", [22, 22, 110, 22]],
    ["s0=-1:d0=366", [110, 110, 88, 110]]
  ] as const) {
    const output = await createFloodfill(options, "gray", new MediaBudgetTracker())(frame, 0);
    assert.deepEqual([output.data[0], output.data[4], output.data[8], output.data[12]], expected);
  }
  for (const options of ["", "s0=88:d0=110", "s0=-1:d0=22", "s0=-1:d0=278", "x=2:s0=-1:d0=110", "y=2:s0=-1:d0=110", "s0=-1:d0=110:enable=0"]) {
    assert.equal(await createFloodfill(options, "gray", new MediaBudgetTracker({ maxMemoryBytes: 1 }))(frame, 0), frame);
  }
  const filter = createFloodfill("s0=-1:d0=110:enable=gte(n,1)", "gray", new MediaBudgetTracker());
  assert.equal(await filter(frame, 0), frame);
  assert.equal((await filter(frame, 1)).data[0], 110);
  for (const options of ["x=-1", "y=65536", "s0=-2", "d0=-1", "d0=65536", "s0=NaN", "d0=bad", "unknown=0"]) {
    assert.throws(() => createFloodfill(options, "gray", new MediaBudgetTracker()), /floodfill/);
  }
  assert.throws(() => createFloodfill("", "rgba", new MediaBudgetTracker()), /grayscale input/);
  await assert.rejects(createFloodfill("s0=-1:d0=110", "gray16le", new MediaBudgetTracker())(frame, 0), /retained 16-bit/);
});

it("checks CPU and cancellation during connected-region traversal", async () => {
  const frame = { width: 16384, height: 1, data: new Uint8Array(16384 * 4),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
  await assert.rejects(createFloodfill("d0=110", "gray", budget)(frame, 0), /CPU limit/);
  const controller = new AbortController();
  const reason = new Error("stop floodfill");
  const pending = createFloodfill("d0=110", "gray", new MediaBudgetTracker(), controller.signal)(frame, 0);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

it("picks each frame's seed and keeps distinct frames in order through command dispatch", async () => {
  const volume = Volume.fromJSON({ "/in": Buffer.from([22, 22, 88, 22, 88, 22, 33, 77, 33, 33, 77, 33]) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "3x2", "-framerate", "4",
      "-i", "/in", "-vf", "floodfill=s0=-1:d0=110", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/out"), Buffer.from([110, 110, 88, 110, 88, 22, 110, 77, 33, 110, 77, 33]));
});
