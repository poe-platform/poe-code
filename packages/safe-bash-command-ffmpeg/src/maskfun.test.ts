import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createMaskfun } from "./maskfun.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete output hashes recorded with FFmpeg 7.0.2, including all frames.
const cases = JSON.parse(readFileSync(new URL("./fixtures/maskfun.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; input: string; sha256: string;
}[];
for (const fixture of cases) {
  it(`matches recorded maskfun ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex") });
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

it("keeps both threshold boundaries and low-order 16-bit samples in either byte order", async () => {
  for (const format of [8, 29, 30]) {
    const values = [0, 29, 30, 31, 199, 200, 201, 255];
    const data = Uint8Array.from(values.flatMap(value => [value, value, value, 255]));
    const pixels = new Uint8Array(values.length * (format === 8 ? 1 : 2));
    const view = new DataView(pixels.buffer);
    values.forEach((value, i) => {
      if (format === 8) pixels[i] = value;
      else view.setUint16(i * 2, value, format === 30);
    });
    const frame = { width: 8, height: 1, data, ptsSeconds: 1.75, durationSeconds: 0.25, keyframe: false,
      native: { width: 8, height: 1, rgba: data, pixels, format, colorspace: 5, fullRange: 1 } };
    const before = structuredClone(frame);
    const pixelFormat = format === 8 ? "gray" : format === 29 ? "gray16be" : "gray16le";
    const output = await createMaskfun("low=30:high=200:sum=65535", pixelFormat, new MediaBudgetTracker())(frame);
    const samples = new DataView(output.native!.pixels.buffer);
    assert.deepEqual(values.map((_, i) => format === 8 ? samples.getUint8(i) : samples.getUint16(i * 2, format === 30)),
      [0, 0, 0, 31, 199, 200, format === 8 ? 255 : 65535, format === 8 ? 255 : 65535]);
    assert.equal(output.native?.rgba, output.data);
    assert.equal(output.native?.format, format);
    assert.equal(output.ptsSeconds, frame.ptsSeconds);
    assert.equal(output.durationSeconds, frame.durationSeconds);
    assert.equal(output.keyframe, frame.keyframe);
    assert.deepEqual(frame, before);
    const bytes = data.byteLength + pixels.byteLength;
    await assert.rejects(createMaskfun("sum=65535", pixelFormat, new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 }))(frame), /maxMemoryBytes/);
    await assert.rejects(createMaskfun("sum=65535", pixelFormat, new MediaBudgetTracker({ maxPixelsPerFrame: 7 }))(frame), /maxPixelsPerFrame/);
  }
});

it("uses the input average for sum, fills at equality, and bypasses an unselected plane", async () => {
  const data = Uint8Array.of(10, 10, 10, 255, 30, 30, 30, 255);
  const frame = { width: 2, height: 1, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  for (const [options, expected] of [
    ["", [0, 0]],
    ["low=10:high=25:sum=21:fill=7", [0, 255]],
    ["low=10:high=25:sum=20:fill=7", [7, 7]],
    ["10:25:15:7:20", [7, 7]],
    ["sum=0:fill=65535", [255, 255]],
    ["low=30:high=10:sum=65535", [0, 0]]
  ] as const) {
    const output = await createMaskfun(options, "gray", new MediaBudgetTracker({ maxMemoryBytes: 8 }))(frame);
    assert.deepEqual([output.data[0], output.data[4]], expected);
    assert.equal(output.native, undefined);
  }
  assert.equal(await createMaskfun("planes=14", "gray", new MediaBudgetTracker({ maxMemoryBytes: 1 }))(frame), frame);
  for (const options of ["low=-1", "high=65536", "sum=NaN", "fill=bad", "planes=16", "unknown=0"]) {
    assert.throws(() => createMaskfun(options, "gray", new MediaBudgetTracker()), /maskfun:/);
  }
  assert.throws(() => createMaskfun("", "rgba", new MediaBudgetTracker()), /grayscale input/);
  await assert.rejects(createMaskfun("sum=65535", "gray16le", new MediaBudgetTracker())(frame), /retained 16-bit/);
});

it("checks CPU and cancellation inside both the sum and threshold pixel loops", async () => {
  const frame = { width: 16384, height: 1, data: new Uint8Array(16384 * 4),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  for (const options of ["sum=65535", "sum=255"]) {
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
    await assert.rejects(createMaskfun(options, "gray", budget)(frame), /CPU limit/);
    const controller = new AbortController();
    const reason = new Error("stop maskfun");
    const pending = createMaskfun(options, "gray", new MediaBudgetTracker(), controller.signal)(frame);
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
  }
});
