import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4, probeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/h264-sar.json" with { type: "json" };

for (const reference of fixture.cases) {
  it(`matches native H.264 stream/frame aspect and decoded pixels: ${reference.name}`, async () => {
    const input = Buffer.from(fixture.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in.y4m": input });
    async function run(args: string[]) {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    await run(reference.args);
    const encoded = volume.readFileSync("/out.mp4") as Buffer;
    const probe = probeMp4(encoded, { showFrames: true });
    assert.deepEqual(probe.streams.map(({ index, codec_name, width, height, pix_fmt, sample_aspect_ratio, display_aspect_ratio }) =>
      ({ index, codec_name, width, height, pix_fmt, sample_aspect_ratio, display_aspect_ratio })), reference.streams);
    assert.deepEqual(probe.frames!.map(({ width, height, sample_aspect_ratio }) =>
      ({ width, height, sample_aspect_ratio })), reference.frames);
    await run(["-v", "error", "-i", "/out.mp4", "-pix_fmt", "yuv444p", "/decoded.y4m"]);
    assert.deepEqual(volume.readFileSync("/decoded.y4m"), Buffer.from(reference.decodedHex, "hex"));
    await run(["-v", "error", "-i", "/out.mp4", "-c", "copy", "/copy.mp4"]);
    const copied = volume.readFileSync("/copy.mp4") as Buffer;
    const track = parseMp4(copied).tracks[0]!;
    assert.deepEqual(track.samples.map(sample => sample.data), parseMp4(encoded).tracks[0]!.samples.map(sample => sample.data));
    assert.equal(probeMp4(copied).streams[0]!.sample_aspect_ratio, reference.streams[0]!.sample_aspect_ratio);
    await run(["-v", "error", "-i", "/in.y4m", "-pix_fmt", "yuv444p", "/direct.y4m"]);
    assert.deepEqual(volume.readFileSync("/direct.y4m"), input);
    assert.deepEqual(volume.readFileSync("/in.y4m"), input);
  });
}

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 }, { maxCpuMs: -1 }] as const) {
  it(`enforces ${JSON.stringify(limits)} while encoding a non-square H.264 input`, async () => {
    const volume = Volume.fromJSON({ "/in.y4m": Buffer.from(fixture.inputHex, "hex"), "/out.mp4": "KEEP" });
    let stderr = "";
    const execute = () => executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg", args: fixture.cases[0]!.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if ("maxCpuMs" in limits) await assert.rejects(execute, { name: "MediaLimitExceededError", limitName: "maxCpuMs" });
    else {
      assert.equal((await execute()).exitCode, 1, stderr);
      assert.ok(stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), stderr);
    }
    assert.equal(volume.readFileSync("/out.mp4").toString(), "KEEP");
  });
}

it("preserves cancellation without replacing H.264 output", async () => {
  const volume = Volume.fromJSON({ "/in.y4m": Buffer.from(fixture.inputHex, "hex"), "/out.mp4": "KEEP" });
  const controller = new AbortController();
  const reason = new Error("stop H.264 encode");
  controller.abort(reason);
  await assert.rejects(() => executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: fixture.cases[0]!.args, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), error => error === reason);
  assert.equal(volume.readFileSync("/out.mp4").toString(), "KEEP");
});
