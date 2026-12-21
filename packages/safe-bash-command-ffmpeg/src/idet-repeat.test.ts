import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { idet } from "./idet.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output, independently checked against per-frame
// alpha/delta/gamma measurements. No native executable is needed at test time.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/idet-repeat.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { name: string; args: string[]; metadata: string; flags: string[] }[];
};

for (const sample of fixture.cases) {
  it(`matches recorded idet ${sample.name} metadata, timing, flags and pixels`, async () => {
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
    const flags = stderr.split("\n").filter(line => line.includes(" i:"))
      .map(line => line.split(" i:")[1]!.split(" ")[0]);
    assert.deepEqual(flags, sample.flags);
  });
}

it("uses strict float32 comparisons and checks top before bottom", async () => {
  for (const [threshold, expected] of [[1, "neither"], [0.99999999, "neither"], [0.5, "top"], [0, "top"], [-1, "top"], [3.4028234663852886e38, "neither"]] as const) {
    const frames = [0, 40].map(value => ({
      width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(value),
      ptsSeconds: value / 160, durationSeconds: 0.25, keyframe: true
    }));
    const output = [];
    for await (const frame of idet(frames, `rep_thres=${threshold}`, "gray", new MediaBudgetTracker(),
      { logLevel: 0, async write() {} })) output.push(frame);
    assert.equal(output[0]!.filterMetadata!["lavfi.idet.repeated.current_frame"], "neither");
    assert.equal(output[1]!.filterMetadata!["lavfi.idet.repeated.current_frame"], expected, String(threshold));
  }
});

it("rejects invalid repeat thresholds before reading input", async () => {
  for (const value of ["-2", "3.5e38", "NaN", ""]) {
    const source = { [Symbol.asyncIterator]() { assert.fail("read input before validating rep_thres"); } };
    const frames = idet(source, `rep_thres=${value}`, "gray", new MediaBudgetTracker(),
      { logLevel: 0, async write() {} });
    await assert.rejects(frames.next(), /idet/);
  }
});

it("bounds per-frame diagnostics with a custom repeat threshold", async () => {
  const budget = new MediaBudgetTracker({ maxOutputBytes: 64 });
  const frames = idet([{
    width: 8, height: 8, data: new Uint8Array(8 * 8 * 4),
    ptsSeconds: 0, durationSeconds: 0.25, keyframe: true
  }], "rep_thres=0.5", "gray", budget,
  { logLevel: 48, async write() { assert.fail("wrote oversized diagnostics"); } });
  await assert.rejects(frames.next(), { limitName: "maxOutputBytes" });
});
