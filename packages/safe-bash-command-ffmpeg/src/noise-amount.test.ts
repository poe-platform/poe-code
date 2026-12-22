import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, MediaBudgetTracker, parseMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { filterBitstream } from "./bitstream.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/noise-amount.json", import.meta.url), "utf8")) as {
  inputHex: string; outputs: Record<string, string>;
};
const input = Buffer.from(fixture.inputHex, "hex");

for (const flag of ["-bsf", "-bsf:v"]) {
  for (const [filter, expected] of Object.entries(fixture.outputs)) {
    it(`matches recorded packet bytes for ${flag} ${filter}`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      const args = ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-framerate", "5", "-i", "/in", "-c:v", "copy", flag, filter, "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: 8388608, maxCpuMs: 1000 } }), {
        command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, 3072);
      assert.equal(createHash("sha256").update(output).digest("hex"), expected);
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}

const doc = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 2 }));
const track = { ...doc.tracks[0]!, samples: doc.tracks[0]!.samples.map(sample => ({
  ...sample, data: new Uint8Array([1, 2, 3, 4]), size: 4
})) };

for (const [options, expected] of [
  ["amount=0", [[1, 2, 3, 4], [1, 2, 3, 4]]],
  ["amount=0.5", [[1, 2, 3, 4], [1, 2, 3, 4]]],
  ["amount=1", [[2, 5, 9, 14], [16, 19, 23, 28]]],
  ["amount=2", [[2, 2, 3, 14], [16, 2, 3, 28]]],
  ["amount=-1", [[2, 5, 9, 14], [1, 2, 3, 4]]],
  ["amount='eq(n,1)'", [[1, 2, 3, 4], [16, 19, 23, 28]]],
  ["amount=1:drop='eq(n,0)'", [[3, 6, 10, 15]]],
  ["amount=1:dropamount=2", [[3, 6, 10, 15]]]
] as const) {
  it(`applies ${options} with independent state and without mutating source packets`, () => {
    const audio = { ...track, type: "audio" as const };
    const tracks = [track, { ...track, id: 2 }, audio];
    const before = structuredClone(tracks);
    const budget = new MediaBudgetTracker();
    const output = filterBitstream(tracks, `noise=${options}`, budget);
    for (const filtered of output.slice(0, 2)) {
      assert.deepEqual(filtered.samples.map(sample => Array.from(sample.data)), expected);
      for (const sample of filtered.samples) {
        assert.deepEqual({ ...sample, data: undefined }, { ...track.samples.find(source => source.pts === sample.pts)!, data: undefined });
      }
    }
    assert.equal(output[2], audio);
    assert.deepEqual(tracks, before);
    if (options === "amount=0" || options === "amount=0.5") {
      assert.equal(output[0]!.samples[0], track.samples[0]);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    } else assert.equal(budget.getStats().currentMemoryBytes, (options === "amount='eq(n,1)'" ? 1 : expected.length) * 4 * 2);
  });
}

it("applies each chained noise filter to the preceding filter's bytes", () => {
  const output = filterBitstream([track], "noise=amount=1,null,noise=amount=1", new MediaBudgetTracker());
  assert.deepEqual(output[0]!.samples.map(sample => Array.from(sample.data)), [[3, 9, 19, 34], [51, 71, 95, 124]]);
});

it("supports synchronous packet copying and audio filter selection", () => {
  const source = Buffer.from(serializeMp4({ ...doc, tracks: [track] }));
  const volume = Volume.fromJSON({ "/in.mp4": source });
  const args = ["-y", "-v", "error", "-i", "/in.mp4", "-c", "copy", "-bsf", "noise=amount=1", "/out.mp4"];
  assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
  assert.deepEqual(parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!.samples.map(sample => Array.from(sample.data)),
    [[2, 5, 9, 14], [16, 19, 23, 28]]);
  assert.deepEqual(volume.readFileSync("/in.mp4"), source);
  const audio = { ...track, type: "audio" as const };
  const output = filterBitstream([track, audio], "noise=amount=1", new MediaBudgetTracker(), "audio");
  assert.equal(output[0], track);
  assert.deepEqual(output[1]!.samples.map(sample => Array.from(sample.data)), [[2, 5, 9, 14], [16, 19, 23, 28]]);
});

it("checks CPU within a retained packet and accounts for all copied packet storage", () => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  const reason = new Error("stop packet processing");
  budget.checkCpu = () => { if (++checks === 3) throw reason; };
  const data = new Uint8Array(8192).fill(1);
  assert.throws(() => filterBitstream([{ ...track, samples: [{ ...track.samples[0]!, data }] }],
    "noise=amount=1", budget), error => error === reason);
  assert.ok(data.every(byte => byte === 1));
  assert.equal(checks, 3);
  assert.throws(() => filterBitstream([track], "noise=amount=1", new MediaBudgetTracker({ maxMemoryBytes: 7 })),
    { limitName: "maxMemoryBytes" });
  assert.throws(() => filterBitstream([track], "noise=amount=1", new MediaBudgetTracker({ maxOutputBytes: 3 })),
    { limitName: "maxOutputBytes" });
});

for (const filter of ["noise=amount=", "noise=amount=unknown", "noise=amount=2147483648"]) {
  it(`rejects ${filter} without replacing output in either API`, async () => {
    const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(serializeMp4({ ...doc, tracks: [track] })), "/out.mp4": "existing" });
    const args = ["-y", "-v", "error", "-i", "/in.mp4", "-c", "copy", "-bsf:v", filter, "/out.mp4"];
    assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
      () => assert.fail("invalid filter must not write output")), undefined);
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    }, volume);
    assert.notEqual(result.exitCode, 0);
    assert.equal(volume.readFileSync("/out.mp4", "utf8"), "existing");
  });
}

it("preserves cancellation and caller budget failures without writing output", async () => {
  const reason = new Error("cancel packet noise");
  for (const overrides of [{ signal: AbortSignal.abort(reason) }, { checkBudget() { throw reason; } }]) {
    const volume = Volume.fromJSON({ "/in": input, "/out": "existing" });
    await assert.rejects(executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-y", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-i", "/in", "-c", "copy", "-bsf", "noise=amount=1", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }, ...overrides
    }, volume), error => error === reason);
    assert.equal(volume.readFileSync("/out", "utf8"), "existing");
  }
});
