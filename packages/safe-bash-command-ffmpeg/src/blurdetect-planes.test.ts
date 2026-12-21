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

// Compact FFmpeg 7.0.2 recordings, shared YUV444P input with distinct blur on each plane.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/blurdetect-planes.json.gz", import.meta.url))).toString()) as {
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

  it(`preserves frame count, clocks and metadata with ${recording.name} plane mask`, async () => {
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

it("charges selected-plane work and reuses one bounded block buffer", async () => {
  const checks = new Map<number, number>();
  const scratch = 32 * 32 * 5 + 16 * 4;
  for (const planes of [0, 1, 2, 4, 7]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + 384 });
    let calls = 0;
    budget.checkCpu = () => { calls++; };
    const output = await collect(blurdetect([frame(), frame()], `${argument}:planes=${planes}`, "yuv444p", budget,
      { logLevel: 0, async write() {} }));
    assert.equal(output.length, 2);
    assert.equal(budget.getStats().peakMemoryBytes, scratch + 384);
    assert.equal(budget.getStats().currentMemoryBytes, 384);
    checks.set(planes, calls);
  }
  assert.equal(checks.get(0), 2, "no planes performs only the per-frame CPU check");
  for (const plane of [1, 2, 4]) {
    assert.ok(checks.get(plane)! > checks.get(0)!);
    assert.ok(checks.get(7)! > checks.get(plane)! * 2, "all planes accounts for chroma work");
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch - 1 });
  await assert.rejects(collect(blurdetect([frame()], `${argument}:planes=7`, "yuv444p", budget,
    { logLevel: 0, async write() {} })), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("cancels and enforces CPU limits during later selected planes", async () => {
  let firstPlaneChecks = 0;
  const measured = new MediaBudgetTracker();
  measured.checkCpu = () => { firstPlaneChecks++; };
  await collect(blurdetect([frame()], argument, "yuv444p", measured, { logLevel: 0, async write() {} }));
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const reason = new Error("stop later plane");
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === firstPlaneChecks + 1) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(collect(blurdetect([frame()], `${argument}:planes=7`, "yuv444p", budget,
      { logLevel: 40, async write() { assert.fail("diagnostic after interruption"); } }, controller.signal)), error => error === reason);
    assert.ok(checks > firstPlaneChecks);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bounds per-frame and final diagnostics with all or no planes", async () => {
  for (const planes of [0, 7]) {
    const recording = fixture.cases[planes === 0 ? 4 : 3]!;
    const frameBytes = `[blurdetect] ${recording.diagnostics[0]}\n`.length;
    const meanBytes = `[blurdetect] ${recording.diagnostics[3]}\n`.length;
    for (const maxOutputBytes of [frameBytes - 1, 2 * frameBytes - 1, 2 * frameBytes + meanBytes - 1]) {
      let bytes = 0;
      const budget = new MediaBudgetTracker({ maxOutputBytes });
      await assert.rejects(collect(blurdetect([frame(), frame()], `${argument}:planes=${planes}`, "yuv444p", budget,
        { logLevel: 40, async write(text) { bytes += text.length; } })), { limitName: "maxOutputBytes" });
      assert.ok(bytes <= maxOutputBytes);
      assert.ok(budget.getStats().currentMemoryBytes <= 384, "scratch released on diagnostic limit");
    }
  }
});
