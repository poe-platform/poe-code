import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { parseMjpeg } from "./mjpeg.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import fixture from "./fixtures/mjpeg.json" with { type: "json" };

const picture = Buffer.from(fixture.jpegHex, "hex");
const input = Buffer.concat([picture, picture, picture]);

for (const sync of [false, true]) {
  for (const { name, args, native } of fixture.cases) {
    it(`copies ${name} as distinct packets (sync=${sync})`, async () => {
      const files = new Map<string, Uint8Array>([["/in", input]]);
      let stderr = "";
      if (sync) {
        // The synchronous shortcut delegates checksum muxers to the async command.
        const copyArgs = args.map(value => value === "framecrc" ? "avi" : value);
        assert.equal(evalSyncFfmpeg(copyArgs, undefined, path => files.get(path),
          (path, data) => { files.set(path, data); return true; }), "");
        const track = allMediaAsts().find(ast => ast.id === "avi")!.parse(files.get("/out")!).tracks[0]!;
        assert.equal(track.samples.length, 3);
        for (const [index, sample] of track.samples.entries()) {
          assert.deepEqual(Buffer.from(sample.data), picture);
          assert.equal(sample.pts / track.timescale, index / 25);
          assert.equal(sample.duration / track.timescale, 1 / 25);
        }
      } else {
        const result = await executeWithFiles(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, files);
        assert.equal(result.exitCode, 0, stderr);
        const output = new TextDecoder().decode(files.get("/out"));
        assert.equal(output.split("\n").slice(1).join("\n"), native.split("\n").slice(1).join("\n"));
      }
    });
  }
}

it("retains packet views without decoding pixels and uses the recorded MJPEG clock", () => {
  const track = parseMjpeg(input).tracks[0]!;
  assert.equal(track.timescale, 1200000);
  assert.equal(track.decodedVideoFrames, undefined);
  assert.deepEqual(track.samples.map(sample => [sample.pts, sample.duration, sample.offset, sample.size]),
    [[0, 48000, 0, 224], [48000, 48000, 224, 224], [96000, 48000, 448, 224]]);
  assert.ok(track.samples.every(sample => sample.data.buffer === input.buffer));
});

for (const limits of [
  { maxInputBytes: input.length - 1 }, { maxStreams: 0 },
  { maxSamplesPerTrack: 2 }, { maxDurationSeconds: 0.1 }, { maxMemoryBytes: 512 + 128 * 2 }
]) {
  it(`bounds MJPEG ${Object.keys(limits)[0]} incrementally`, () => {
    assert.throws(() => parseMjpeg(input, { limits }), error =>
      error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
  });
}

it("checks CPU within compressed JPEG scan data", () => {
  const bytes = Buffer.concat([picture.subarray(0, -2), Buffer.alloc(16384, 42), picture.subarray(-2)]);
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 100) throw new Error("CPU exhausted"); };
  assert.throws(() => parseMjpeg(bytes, { budget }), { message: "CPU exhausted" });
});

it("rejects a truncated trailing JPEG without replacing output", async () => {
  const files = new Map<string, Uint8Array>([["/in", input.subarray(0, -1)], ["/out", Buffer.from("KEEP")]]);
  const result = await executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-y", ...fixture.cases[1]!.args], cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} }
  }, files);
  assert.notEqual(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(files.get("/out")), "KEEP");
});
