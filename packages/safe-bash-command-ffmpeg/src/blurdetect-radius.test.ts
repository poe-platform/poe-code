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

// Compact FFmpeg 7.0.2 recordings, shared input with radius 8 and radius 2.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/blurdetect-radius.json.gz", import.meta.url))).toString()) as {
  inputHex: string; sha256: string;
  cases: { name: string; args: string[]; diagnostics: string[]; scores: number[] }[];
};
const input = Buffer.from(fixture.inputHex, "hex");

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

  it(`preserves frame count, clocks and metadata with ${recording.name} radius`, async () => {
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

it("bounds radius work on selected planes and block scratch", async () => {
  const data = new Uint8Array(32 * 32 * 4);
  const source = { width: 32, height: 32, data, ptsSeconds: 0, durationSeconds: 1 / 4, keyframe: true,
    native: { pixels: input.subarray(0, 3072), rgba: data, width: 32, height: 32, format: 5, colorspace: 0, fullRange: 0 } };
  const scratch = 32 * 32 * 5 + 16 * 4;
  const checks: number[] = [];
  for (const radius of [2, 8]) {
    const argument = `high=0.5:low=0.05:radius=${radius}:block_pct=100:block_width=8:block_height=8:planes=7`;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + 192 });
    let work = 0;
    budget.checkCpu = () => { work++; };
    for await (const output of blurdetect([source], argument, "yuv444p", budget, { logLevel: 0, async write() {} })) {
      assert.equal(output.native, source.native);
    }
    checks.push(work);
    assert.equal(budget.getStats().peakMemoryBytes, scratch + 192);
    assert.equal(budget.getStats().currentMemoryBytes, 192);

    const controller = new AbortController();
    const reason = new Error("radius work interrupted");
    const limited = new MediaBudgetTracker();
    let visited = 0;
    limited.checkCpu = () => { if (++visited === work - 1) controller.abort(reason); };
    await assert.rejects(async () => {
      for await (const ignoredFrame of blurdetect([source], argument, "yuv444p", limited,
        { logLevel: 40, async write() { assert.fail("diagnostic after interrupted analysis"); } }, controller.signal)) {
        assert.fail("frame after interrupted analysis");
      }
    }, error => error === reason);
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
  assert.ok(checks[1]! > checks[0]!, "larger radius must charge additional search work");
});

for (const recording of fixture.cases) {
  it(`bounds ${recording.name} diagnostics including the final mean`, async () => {
    const frames = Array.from({ length: 3 }, (_, n) => {
      const data = new Uint8Array(32 * 32 * 4);
      return { width: 32, height: 32, data, ptsSeconds: n / 4, durationSeconds: 1 / 4, keyframe: true,
        native: { pixels: input.subarray(n * 3072, (n + 1) * 3072), rgba: data, width: 32, height: 32, format: 5, colorspace: 0, fullRange: 0 } };
    });
    const argument = recording.args[recording.args.indexOf("-vf") + 1]!.slice("blurdetect=".length);
    const reports = recording.diagnostics.map(line => `[blurdetect] ${line}\n`);
    for (const limit of [reports[0]!.length - 1, reports.slice(0, 2).join("").length - 1, reports.join("").length - 1]) {
      let diagnostics = "";
      const budget = new MediaBudgetTracker({ maxOutputBytes: limit });
      await assert.rejects(async () => {
        for await (const ignoredFrame of blurdetect(frames, argument, "yuv444p", budget,
          { logLevel: 40, async write(text) { diagnostics += text; } })) { /* Consume frames through the summary. */ }
      }, { limitName: "maxOutputBytes" });
      assert.ok(diagnostics.length <= limit);
      if (limit === reports.join("").length - 1) assert.equal(diagnostics, reports.slice(0, 3).join(""));
    }
  });
}
