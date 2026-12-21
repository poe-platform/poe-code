import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { blurdetect } from "./blurdetect.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Compact FFmpeg 7.0.2 recordings, shared input with distinct active thresholds.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/blurdetect-thresholds.json.gz", import.meta.url))).toString()) as {
  inputHex: string; sha256: string;
  cases: { name: string; args: string[]; diagnostics: string[]; scores: number[] }[];
};
const input = Buffer.from(fixture.inputHex, "hex");
const argument = fixture.cases[0]!.args[fixture.cases[0]!.args.indexOf("-vf") + 1]!.slice("blurdetect=".length);

function frame() {
  const data = new Uint8Array(32 * 32 * 4);
  return { width: 32, height: 32, data, ptsSeconds: 0, durationSeconds: 1 / 4, keyframe: true,
    native: { pixels: input.subarray(0, 3072), rgba: data, width: 32, height: 32, format: 5, colorspace: 0, fullRange: 0 } };
}

async function collect(frames: ReturnType<typeof blurdetect>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}
const quiet = { logLevel: 0, async write() {} };

for (const recording of fixture.cases) {
  it(`matches recorded blurdetect ${recording.name} diagnostics and every YUV444P byte`, async () => {
    assert.equal(createHash("sha256").update(input).digest("hex"), fixture.sha256);
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: recording.args, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), input);
    assert.equal(stderr, recording.diagnostics.map(line => `[blurdetect] ${line}\n`).join(""));
  });

  it(`preserves frame count, clocks and metadata with ${recording.name} thresholds`, async () => {
    const frames = Array.from({ length: 3 }, (_, n) => {
      const data = new Uint8Array(32 * 32 * 4);
      return { width: 32, height: 32, data, ptsSeconds: n / 4, durationSeconds: 1 / 4, keyframe: true,
        native: { pixels: input.subarray(n * 3072, (n + 1) * 3072), rgba: data, width: 32, height: 32, format: 5, colorspace: 0, fullRange: 0 },
        filterMetadata: { origin: "retained" } };
    });
    const argument = recording.args[recording.args.indexOf("-vf") + 1]!.slice("blurdetect=".length);
    let count = 0;
    for await (const output of blurdetect(frames, argument, "yuv444p", new MediaBudgetTracker(), { logLevel: 0, async write() {} })) {
      const source = frames[count]!;
      assert.equal(output.data, source.data);
      assert.equal(output.native, source.native);
      assert.equal(output.ptsSeconds, source.ptsSeconds);
      assert.equal(output.durationSeconds, source.durationSeconds);
      assert.deepEqual(output.filterMetadata, { origin: "retained", "lavfi.blur": recording.scores[count]!.toFixed(6) });
      count++;
    }
    assert.equal(count, 3);
  });
}

it("rounds thresholds to eight bits and accepts positional options", async () => {
  for (const options of ["0.501:0.0501:8:100:8:8:1", argument]) {
    const [output] = await collect(blurdetect([frame()], options, "yuv444p", new MediaBudgetTracker(), quiet));
    assert.equal(output!.filterMetadata!["lavfi.blur"], "4.544027");
  }
  const [output] = await collect(blurdetect([frame()], `${argument}:high=1`, "yuv444p", new MediaBudgetTracker(), quiet));
  assert.equal(output!.filterMetadata!["lavfi.blur"], "-nan");
});

it("measures only selected planes and reuses bounded block scratch", async () => {
  const source = frame();
  const pixels = Buffer.alloc(3072, 80);
  pixels.set(input.subarray(0, 1024), 1024);
  source.native = { ...source.native, pixels };
  const scratch = 32 * 32 * 5 + 16 * 4;
  for (const [planes, score] of [[0, "0.000000"], [1, "-nan"], [2, "4.544027"], [4, "-nan"]] as const) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + 384 });
    const output = await collect(blurdetect([source, source], `${argument}:planes=${planes}`, "yuv444p", budget, quiet));
    assert.equal(output[0]!.filterMetadata!["lavfi.blur"], score);
    assert.equal(output[1]!.filterMetadata!["lavfi.blur"], score);
    assert.equal(budget.getStats().peakMemoryBytes, scratch + 384);
    assert.equal(budget.getStats().currentMemoryBytes, 384);
  }
  await assert.rejects(collect(blurdetect([source], argument, "yuv444p",
    new MediaBudgetTracker({ maxMemoryBytes: scratch - 1 }), quiet)), { limitName: "maxMemoryBytes" });
});

it("accounts for work on later selected planes and releases scratch on failure", async () => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { checks++; };
  await collect(blurdetect([frame()], argument, "yuv444p", budget, quiet));
  const firstPlaneChecks = checks;
  assert.ok(firstPlaneChecks > 1);
  checks = 0;
  const reason = new Error("later plane exhausted CPU");
  const limited = new MediaBudgetTracker();
  limited.checkCpu = () => { if (++checks > firstPlaneChecks) throw reason; };
  await assert.rejects(collect(blurdetect([frame()], `${argument}:planes=7`, "yuv444p", limited,
    { logLevel: 40, async write() { assert.fail("diagnostic after CPU failure"); } })), error => error === reason);
  assert.equal(limited.getStats().currentMemoryBytes, 0);
});

it("releases rejected scratch and metadata reservations without releasing the caller's memory", async () => {
  const scratch = 32 * 32 * 5 + 16 * 4;
  for (const available of [scratch - 1, scratch + 191]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 256 + available });
    budget.allocateMemory(256);
    await assert.rejects(collect(blurdetect([frame()], argument, "yuv444p", budget, quiet)), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 256);
  }
});

it("cancels selected-plane analysis before output and releases scratch", async () => {
  const controller = new AbortController();
  const reason = new Error("stop threshold analysis");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(blurdetect([frame()], `${argument}:planes=7`, "yuv444p", budget,
    { logLevel: 40, async write() { assert.fail("diagnostic after cancellation"); } }, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("bounds threshold diagnostics across frames and the final mean", async () => {
  const recording = fixture.cases[0]!;
  const frameBytes = `[blurdetect] ${recording.diagnostics[0]}\n`.length;
  const meanBytes = "[blurdetect] blur mean: 4.5440269\n".length;
  for (const maxOutputBytes of [frameBytes - 1, 2 * frameBytes - 1, 2 * frameBytes + meanBytes - 1]) {
    let bytes = 0;
    await assert.rejects(collect(blurdetect([frame(), frame()], argument, "yuv444p",
      new MediaBudgetTracker({ maxOutputBytes }), { logLevel: 40, async write(text) { bytes += text.length; } })),
    { limitName: "maxOutputBytes" });
    assert.ok(bytes <= maxOutputBytes);
  }
});

it("rejects invalid threshold, radius, block and plane values", async () => {
  for (const options of ["low=-0.1", "high=1.1", "high=NaN", "low=", "radius=0", "radius=101",
    "block_pct=0", "block_width=-2", "block_height=1.5", "planes=16", "unknown=1"]) {
    await assert.rejects(collect(blurdetect([frame()], options, "yuv444p", new MediaBudgetTracker(), quiet)), /blurdetect:/);
  }
});
