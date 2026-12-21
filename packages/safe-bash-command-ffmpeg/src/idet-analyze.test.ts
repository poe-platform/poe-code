import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { idet } from "./idet.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, verified against independent per-frame measurements.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/idet-analyze.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { name: string; args: string[]; metadata: string; flags: string[]; accuracy: number | null }[];
};

for (const sample of fixture.cases) {
  it(`matches recorded idet ${sample.name} metadata, flags, timing and pixels`, async () => {
    const input = Buffer.from(fixture.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), input);
    assert.equal(volume.readFileSync("/meta", "utf8"), sample.metadata);
    const lines = stderr.split("\n").filter(line => line.includes(" i:"));
    assert.deepEqual(lines.map(line => line.split(" i:")[1]!.split(" ")[0]), sample.flags);
    assert.deepEqual(lines.map(line => Number(line.split("pts_time:")[1]!.trim().split(" ")[0])),
      sample.flags.map((_, index) => index / 4));
    assert.deepEqual(stderr.split("\n").filter(line => line.includes("Final flag accuracy")),
      sample.accuracy === null ? [] : [`[idet] Final flag accuracy ${sample.accuracy}`]);
  });
}

it("rejects invalid analysis counts before reading input", async () => {
  for (const value of ["-1", "2147483648", "NaN", ""]) {
    async function* source() { yield assert.fail("read input before validating analysis count"); }
    await assert.rejects(idet(source(), `analyze_interlaced_flag=${value}`, "gray",
      new MediaBudgetTracker(), { logLevel: 0, async write() {} }).next(), /idet/);
  }
});

function inputFrames() {
  const pixels = Buffer.from(fixture.inputHex, "hex");
  return Array.from({ length: 16 }, (_, index) => {
    const data = new Uint8Array(32 * 24 * 4);
    return { width: 32, height: 24, data, ptsSeconds: index / 4, durationSeconds: 0.25,
      keyframe: true, interlaced: true, topFieldFirst: true, filterMetadata: { origin: "test" },
      native: { pixels: pixels.subarray(index * 768, (index + 1) * 768), rgba: data,
        width: 32, height: 24, format: 8, colorspace: 0, fullRange: 1 } };
  });
}

it("flushes the queued frame once, stops allocating metadata, and preserves retained pixels", async () => {
  const inputs = inputFrames();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4096 });
  const output = [];
  for await (const frame of idet(inputs, "1.04:1.5:3:0:3", "gray", budget,
    { logLevel: 0, async write() { assert.fail("quiet diagnostics"); } })) output.push(frame);
  assert.equal(output.length, inputs.length);
  for (const [index, frame] of output.entries()) {
    assert.equal(frame.native, inputs[index]!.native);
    assert.equal(frame.data, inputs[index]!.data);
    assert.equal(frame.ptsSeconds, inputs[index]!.ptsSeconds);
    assert.equal(frame.durationSeconds, inputs[index]!.durationSeconds);
    assert.equal(frame.interlaced, false);
    assert.equal(frame.topFieldFirst, true);
    assert.equal(inputs[index]!.interlaced, true);
    if (index >= 2) assert.equal(frame.filterMetadata, inputs[index]!.filterMetadata);
  }
  assert.equal(budget.getStats().currentMemoryBytes, 2 * (1536 + 16));
});

it("passes initial progressive frames through before starting marked-frame analysis", async () => {
  const inputs = inputFrames();
  const prefix = { ...inputs[0]!, interlaced: false };
  const output = [];
  for await (const frame of idet([prefix, ...inputs], "analyze_interlaced_flag=3", "gray",
    new MediaBudgetTracker(), { logLevel: 0, async write() {} })) output.push(frame);
  assert.equal(output[0], prefix);
  assert.equal(output.length, inputs.length + 1);
  assert.equal(output.filter(frame => frame.filterMetadata?.["lavfi.idet.single.current_frame"]).length, 2);
});

it("keeps accurate interlace flags and does not count undetermined frames", async () => {
  const inputs = inputFrames().slice(0, 5);
  for (const [index, frame] of inputs.entries()) {
    for (let y = 0; y < 24; y++) frame.native.pixels.fill(40 * index + 20 * (y % 2), y * 32, (y + 1) * 32);
  }
  let log = "";
  const output = [];
  for await (const frame of idet(inputs, "analyze_interlaced_flag=3", "gray", new MediaBudgetTracker(),
    { logLevel: 32, async write(text) { log += text; } })) output.push(frame);
  assert.ok(log.includes("Final flag accuracy 2\n"), log);
  assert.equal(output.filter(frame => frame.filterMetadata?.["lavfi.idet.single.current_frame"]).length, 2);
  assert.ok(output.every(frame => frame.interlaced && frame.topFieldFirst));
  for (const frame of inputs) frame.native.pixels.fill(0);
  const unknown = [];
  for await (const frame of idet(inputs, "analyze_interlaced_flag=3", "gray", new MediaBudgetTracker(),
    { logLevel: 0, async write() {} })) unknown.push(frame);
  assert.equal(unknown.length, inputs.length);
  assert.ok(unknown.every(frame => frame.filterMetadata?.["lavfi.idet.single.current_frame"] === "undetermined" && !frame.interlaced));
});

it("cancels before flushing the queued frame and releases detector state", async () => {
  const controller = new AbortController();
  const budget = new MediaBudgetTracker();
  const reason = new Error("stop before queued frame");
  const frames = idet(inputFrames(), "analyze_interlaced_flag=3", "gray", budget,
    { logLevel: 32, async write() { controller.abort(reason); } }, controller.signal);
  await frames.next();
  await frames.next();
  await assert.rejects(frames.next(), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * (1536 + 16));
});

it("bounds completion diagnostics and closes the input on failure", async () => {
  let closed = false;
  async function* source() {
    try { yield* inputFrames(); }
    finally { closed = true; }
  }
  const frames = idet(source(), "analyze_interlaced_flag=3", "gray",
    new MediaBudgetTracker({ maxOutputBytes: 1 }),
    { logLevel: 32, async write() { assert.fail("unbounded completion diagnostic"); } });
  await frames.next();
  await frames.next();
  await assert.rejects(frames.next(), { limitName: "maxOutputBytes" });
  assert.equal(closed, true);
});

it("allows scheduled cancellation during progressive bypass", async () => {
  const controller = new AbortController();
  const reason = new Error("stop bypass");
  const input = { ...inputFrames()[0]!, interlaced: false };
  const budget = new MediaBudgetTracker();
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(async () => {
      for await (const frame of idet(Array(2048).fill(input), "analyze_interlaced_flag=3", "gray", budget,
        { logLevel: 0, async write() {} }, controller.signal)) assert.equal(frame, input);
    }, error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearTimeout(timer); }
});
