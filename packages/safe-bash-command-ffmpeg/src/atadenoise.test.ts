import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaResourceLimits, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { atadenoise } from "./atadenoise.js";
import { createFfmpegCommand } from "./index.js";

const input = Buffer.from([36, 40, 44, 192, 44, 40, 36, 32, 30].flatMap(value => [0, 4, 8, 12].map(delta => value + delta)));
async function render(filter: string, graph = false, destination = "pipe:1", bytes = input, pixelFormat = "gray", limits?: MediaResourceLimits) {
  const volume = Volume.fromJSON({ "/out.raw": "keep" });
  volume.writeFileSync("/in.raw", bytes);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-hide_banner", "-nostats", "-v", "info", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat, "-video_size", "2x2", "-framerate", "4", "-i", "/in.raw",
      ...(graph ? ["-filter_complex", `[0:v]${filter},showinfo[out]`, "-map", "[out]"] : ["-vf", `${filter},showinfo`]),
      "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-bitexact", "-f", "rawvideo", destination],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } }
  } as never, volume);
  return { ...result, volume, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

for (const graph of [false, true]) {
  for (const [filter, expected] of [
    ["null", input.toString("hex")],
    ["atadenoise=s=5:0a=0.10:0b=0.30", "262a2e32272b2f332a2e3236c0c4c8cc2c303438282c303424282c3022262a2e2024282c"],
    ["atadenoise=s=5:0a=0.10:0b=0.30:a=s", "262a2e32272b2f33282c3034c0c4c8cc282c3034262a2e3224282c3022262a2e2024282c"],
    ["atadenoise=s=5:p=0", input.toString("hex")]
  ]) {
    it(`renders all native bytes and timestamps for ${filter} (graph=${graph})`, async () => {
      const result = await render(filter!, graph);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.toString("hex"), expected);
      const pts = result.stderr.split("\n").filter(line => line.includes("pts_time:")).map(line =>
        Number(line.split("pts:")[1]!.trim().split(" ")[0]));
      assert.deepEqual(pts, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    });
  }
}

for (const option of ["s=4", "s=130", "a=bad", "0a=0.31", "0b=-1", "bogus=1"]) {
  it(`rejects invalid ${option}`, async () => {
    const result = await render(`atadenoise=${option}`, false, "/out.raw");
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout.length, 0);
    assert.equal(result.volume.readFileSync("/out.raw", "utf8"), "keep");
  });
}

const yuv444 = Buffer.from([80, 80, 80, 80, 128, 128, 128, 128, 128, 128, 128, 128]);
for (const [format, bytes] of [["yuv444p", yuv444], ["gray", yuv444.subarray(0, 4)]] as const) {
  it(`drains one ${format} frame unchanged with no selected planes`, async () => {
    const result = await render("atadenoise=s=5:p=0", false, "pipe:1", bytes, format);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, bytes);
    assert.deepEqual(result.volume.readFileSync("/in.raw"), bytes);
    const frames = result.stderr.split("\n").filter(line => line.includes("pts_time:"));
    assert.equal(frames.length, 1);
    assert.equal(Number(frames[0]!.split("pts:")[1]!.trim().split(" ")[0]), 0);
    assert.equal(Number(frames[0]!.split("pts_time:")[1]!.trim().split(" ")[0]), 0);
  });
}

for (const limits of [{ maxInputBytes: 11 }, { maxFrames: 0 }, { maxPixelsPerFrame: 3 }, { maxMemoryBytes: 1 }]) {
  it(`keeps input limits with no selected planes: ${JSON.stringify(limits)}`, async () => {
    const result = await render("atadenoise=s=5:p=0", false, "/out.raw", yuv444, "yuv444p", limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.volume.readFileSync("/out.raw", "utf8"), "keep");
    assert.deepEqual(result.volume.readFileSync("/in.raw"), yuv444);
  });
}

function retainedFrames(count: number): MediaVideoFrame[] {
  return Array.from({ length: count }, (_, index) => {
    const data = Uint8Array.from(Array.from({ length: 4 }, () => [80 + index, 80 + index, 80 + index, 255]).flat());
    return Object.freeze({ width: 2, height: 2, data, ptsSeconds: index / 4, durationSeconds: 1 / 4, keyframe: true,
      native: Object.freeze({ format: 5, pixels: new Uint8Array(yuv444), rgba: data, width: 2, height: 2, colorspace: 2, fullRange: 0 }) });
  });
}

for (const size of [5, 129]) {
  it(`retains native frame identity and PTS without pixel allocations (s=${size})`, async t => {
    const frames = retainedFrames(9);
    const before = structuredClone(frames);
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
    const allocate = t.mock.method(budget, "allocateMemory");
    const output = await atadenoise(frames, `s=${size}:p=0`, "yuv444p", budget);
    assert.equal(output.length, frames.length);
    output.forEach((frame, index) => assert.equal(frame, frames[index]));
    assert.deepEqual(frames, before);
    assert.equal(allocate.mock.callCount(), 0);
  });
}

for (const [phase, stopAt] of [["queueing", 2], ["draining", 11]] as const) {
  it(`honors cancellation while ${phase} with no selected planes`, async t => {
    const frames = retainedFrames(9);
    const before = structuredClone(frames);
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const stopped = new Error("cancel atadenoise");
    let checks = 0;
    t.mock.method(budget, "checkCpu", () => { if (++checks === stopAt) controller.abort(stopped); });
    await assert.rejects(atadenoise(frames, "s=5:p=0", "yuv444p", budget, controller.signal), error => error === stopped);
    assert.equal(checks, stopAt);
    assert.deepEqual(frames, before);
  });
}

it("still rejects unsupported selected YUV planes", async () => {
  for (const planes of [1, 2]) {
    await assert.rejects(atadenoise(retainedFrames(1), `s=5:p=${planes}`, "yuv444p", new MediaBudgetTracker()),
      { message: "atadenoise: only 8-bit grayscale input is supported" });
  }
});

it("keeps the queue size bound with no selected planes", async () => {
  await assert.rejects(atadenoise(retainedFrames(1), "s=130:p=0", "yuv444p", new MediaBudgetTracker()),
    { message: "atadenoise: s must be between 5 and 129" });
});
