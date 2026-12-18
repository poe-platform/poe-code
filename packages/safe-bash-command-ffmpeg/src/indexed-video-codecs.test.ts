import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const movie = createSyntheticMp4({ width: 1, height: 1, frameCount: 1, includeAudio: false });
const image = new TextEncoder().encode("P6\n1 1\n255\nabc");

async function run(codecs: string[], input = movie, output = "/out.mov", options: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(input), [output]: "KEEP" });
  const reads: string[] = [];
  const writes: string[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-y", "-i", "/in", ...codecs, output], cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { reads.push(path); return bytes; },
    create(path) { writes.push(path); }
  }));
  return { ...result, stderr, reads, writes, output: volume.readFileSync(output) as Buffer };
}

for (const sync of [false, true]) {
  for (const codecs of [
    ["-c:v:0", "copy"], ["-codec:v:0", "copy"], ["-c:v:00", "copy"],
    ["-c:v", "unknown", "-c:v:0", "copy"],
    ["-c:v:0", "unknown", "-codec:v", "copy"],
    ["-c:v:0", "unknown", "-vcodec", "copy"],
    ["-c:v:0", "unknown", "-c", "copy"],
    ["-codec", "copy", "-codec:v:0", "copy"],
    ["-c:v:0", "unknown", "-c:v:0", "copy", "-c:v:1", "unknown"]
  ]) {
    it(`copies video packet bytes and timestamps: ${codecs.join(" ")} (sync=${sync})`, async () => {
      let output: Uint8Array | undefined;
      if (sync) {
        assert.equal(evalSyncFfmpeg(["-y", "-i", "/in.mov", ...codecs, "/out.mov"], undefined,
          () => movie, (_path, bytes) => { output = bytes; return true; }), "");
      } else {
        const result = await run(codecs);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.ok(result.reads.includes("/in"));
        assert.ok(result.writes.includes("/out.mov"));
        output = result.output;
      }
      assert.ok(output);
      const actual = parseMp4(output).tracks[0]!;
      const expected = parseMp4(movie).tracks[0]!;
      assert.equal(actual.timescale, expected.timescale);
      const packets = (track: typeof actual) => track.samples.map(sample => ({
        data: Array.from(sample.data), dts: sample.dts, pts: sample.pts,
        cts: sample.cts, duration: sample.duration, isKeyframe: sample.isKeyframe
      }));
      assert.deepEqual(packets(actual), packets(expected));
    });
  }
}

for (const [codecs, signature] of [
  [["-c:v:0", "png"], "89504e470d0a1a0a"],
  [["-codec:v:0", "png"], "89504e470d0a1a0a"],
  [["-codec", "copy", "-codec:v:0", "png"], "89504e470d0a1a0a"],
  [["-c:v:1", "png"], "ffd8"],
  [["-c:v:9", "unknown"], "ffd8"],
  [["-c:v:0", "png", "-c:v", "mjpeg"], "ffd8"],
  [["-c:v", "mjpeg", "-c:v:0", "png"], "89504e470d0a1a0a"]
] as const) {
  it(`selects the matching image2pipe video encoder: ${codecs.join(" ")}`, async () => {
    const result = await run([...codecs, "-f", "image2pipe"], image, "/out.jpg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.subarray(0, signature.length / 2).toString("hex"), signature);
  });
}

for (const option of ["-c:v:", "-c:v:-1", "-c:v:1.5", "-c:v:foo:0", "-codec:v:0x0", "-codec:v:1e0", "-codec:v:9007199254740992"]) {
  it(`rejects malformed ${option} before media access`, async () => {
    const result = await run([option, "copy"]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Invalid video codec option"), result.stderr);
    assert.deepEqual(result.reads, []);
    assert.deepEqual(result.writes, []);
    assert.equal(result.output.toString(), "KEEP");
    assert.equal(evalSyncFfmpeg(["-i", "/in.mov", option, "copy", "/out.mov"], undefined,
      () => assert.fail("unexpected sync read"), () => assert.fail("unexpected sync write")), undefined);
  });
}

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 }, { maxFrames: 0 }, { maxSamplesPerTrack: 0 }]) {
  it(`retains ${Object.keys(limits)[0]} for indexed video encoding`, async () => {
    const result = await run(["-c:v:0", "png"], image, "/out.png", { limits });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), result.stderr);
    assert.deepEqual(result.writes, []);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("retains cancellation for indexed video copy", async () => {
  const reason = new Error("cancel indexed video");
  await assert.rejects(run(["-c:v:0", "copy"], movie, "/out.mov", {}, AbortSignal.abort(reason)), error => error === reason);
});

it("rejects indexed codecs on multiple mapped video outputs instead of changing every stream", async () => {
  const result = await run(["-map", "0:v", "-map", "0:v", "-c:v:0", "copy"]);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes("Indexed video codecs require a single video output stream"), result.stderr);
  assert.deepEqual(result.writes, []);
  assert.equal(result.output.toString(), "KEEP");
});

it("rejects a missing indexed codec value before media access", async () => {
  const volume = Volume.fromJSON({ "/in.mov": Buffer.from(movie) });
  const reads: string[] = [];
  const writes: string[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-i", "/in.mov", "-c:v:0"], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { reads.push(path); return bytes; }, create(path) { writes.push(path); }
  }));
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("Invalid video codec option"), stderr);
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
});
