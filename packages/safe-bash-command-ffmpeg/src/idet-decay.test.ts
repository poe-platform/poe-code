import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { idet } from "./idet.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, checked independently against fixed-point counters
// and per-frame alpha/delta/gamma measurements. No native executable is used.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/idet-decay.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { name: string; args: string[]; metadata: string; flags: string[]; summary: string }[];
};

for (const sample of fixture.cases) {
  it(`matches recorded idet ${sample.name} decay, flags, timing, pixels and unweighted totals`, async () => {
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
    assert.ok(stderr.includes(sample.summary), stderr);
  });
}

it("rejects invalid half lives before reading input or allocating state", async () => {
  for (const value of ["-2", "2147483648", "NaN", "Infinity", ""]) {
    const budget = new MediaBudgetTracker();
    async function* source() { yield assert.fail("read input before validating half_life"); }
    const frames = idet(source(), `half_life=${value}`, "gray", budget,
      { logLevel: 0, async write() {} });
    await assert.rejects(frames.next(), /idet/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bounds metadata diagnostics when decay is enabled", async () => {
  const sample = fixture.cases[1]!;
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 128 } }), {
    command: "ffmpeg", args: ["-y", ...sample.args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});

it("retains counts for nonpositive half lives and rounds halfway metadata upward", async () => {
  const input = {
    width: 8, height: 8, data: new Uint8Array(8 * 8 * 4),
    ptsSeconds: 0, durationSeconds: 0.25, keyframe: true
  };
  for (const [argument, expected] of [["", "2.00"], ["half_life=0", "2.00"], ["half_life=-1", "2.00"],
    ["half_life=1/3", "1.13"], ["1.04:1.5:3:0.5", "1.25"]]) {
    const output = [];
    for await (const frame of idet([input, input], argument!, "gray", new MediaBudgetTracker(),
      { logLevel: 0, async write() {} })) output.push(frame);
    assert.equal(output[1]!.filterMetadata!["lavfi.idet.single.undetermined"], expected, argument);
  }
});
