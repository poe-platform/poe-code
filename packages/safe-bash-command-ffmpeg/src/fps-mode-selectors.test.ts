import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { y4mAst, type MediaDocument } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

async function run(options: string[], settings: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.raw": Buffer.from([40, 80, 120]), "/out.raw": "KEEP" });
  let stderr = "", reads = 0, writes = 0;
  const result = await executeWithVolume(createFfmpegCommand(settings), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "1x1",
      "-framerate", "1", "-i", "/in.raw", "-vf", "select=not(eq(n\\,1))", ...options,
      "-pix_fmt", "gray", "-f", "rawvideo", "/out.raw"],
    command: "ffmpeg", cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, fs => observeFiles(fs, {
    read(_path, bytes) { reads++; return bytes; }, create() { writes++; }
  }));
  return { ...result, stderr, reads, writes, output: volume.readFileSync("/out.raw") };
}

for (const selector of ["v:1", "V:1", "1", "v:12"]) {
  it(`ignores unmatched fps_mode:${selector} without changing the first stream`, async () => {
    const result = await run([`-fps_mode:${selector}`, "passthrough"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from([40, 120, 120]));
    assert.ok(result.reads > 0);
    assert.ok(result.writes > 0);
  });
}

for (const options of [
  ["-fps_mode", "cfr", "-fps_mode:v:0", "passthrough"],
  ["-fps_mode:v:0", "cfr", "-fps_mode", "passthrough"],
  ["-fps_mode:v:0", "passthrough", "-vsync", "1"]
]) {
  it(`uses the last matching fps_mode over the vsync default: ${options.join(" ")}`, async () => {
    const result = await run(options);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from([40, 120]));
  });
}

for (const selector of ["", "v:-1", "v:foo", "v:1:0", "v:", ":", "v:1.5", "v: 1"]) {
  it(`rejects malformed fps_mode:${selector} before input reads or output mutation`, async () => {
    const result = await run([`-fps_mode:${selector}`, "passthrough"]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Invalid stream specifier"), result.stderr);
    assert.equal(result.reads, 0);
    assert.equal(result.writes, 0);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("rejects invalid modes even on an unmatched stream before reading media", async () => {
  const result = await run(["-fps_mode:v:1", "1"]);
  assert.equal(result.exitCode, 234, result.stderr);
  assert.equal(result.reads, 0);
  assert.equal(result.writes, 0);
});

for (const selector of ["v:1", "V:1", "1"]) {
  it(`applies fps_mode:${selector} independently to two mapped video tracks`, async () => {
    const plugin = y4mAst();
    let document: MediaDocument | undefined;
    const volume = Volume.fromJSON({ "/in.raw": Buffer.from([40, 80, 120]) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ asts: [{ ...plugin, serialize(doc, options) {
      document = doc;
      return plugin.serialize(doc, options);
    } }] }), {
      args: ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "1x1", "-framerate", "1", "-i", "/in.raw",
        "-map", "0:v", "-map", "0:v", "-vf", "select=not(eq(n\\,1))", "-fps_mode:v:0", "cfr",
        `-fps_mode:${selector}`, "passthrough", "/out.y4m"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    // Observe both real filtered tracks at the mux boundary; Y4M writes the first.
    assert.deepEqual(document?.tracks.map(track => track.decodedVideoFrames?.map(frame => frame.ptsSeconds)),
      [[0, 1, 2], [0, 2]]);
  });
}

it("checks output rate conflicts only on matching video streams", async () => {
  const unmatched = await run(["-r", "1", "-fps_mode:v:1", "passthrough"]);
  assert.equal(unmatched.exitCode, 0, unmatched.stderr);
  const matched = await run(["-r", "1", "-fps_mode:v:0", "passthrough"]);
  assert.equal(matched.exitCode, 234, matched.stderr);
  assert.equal(matched.writes, 0);
});

for (const limit of ["maxInputBytes", "maxOutputBytes", "maxMemoryBytes", "maxFrames", "maxSamplesPerTrack"] as const) {
  it(`retains ${limit} for a selected fps_mode`, async () => {
    const result = await run(["-fps_mode:v:0", "passthrough"], { limits: { [limit]: 1 } });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), result.stderr);
    assert.equal(result.writes, 0);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("retains cancellation before media reads", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancel fps mode"));
  await assert.rejects(run(["-fps_mode:v:0", "passthrough"], {}, controller.signal), /cancel fps mode/);
});

it("resets fps_mode selectors between output files", async () => {
  const volume = Volume.fromJSON({ "/in.raw": Buffer.from([40, 80, 120]) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "1x1", "-framerate", "1", "-i", "/in.raw",
      "-vf", "select=not(eq(n\\,1))", "-fps_mode:v:0", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/first.raw",
      "-vf", "select=not(eq(n\\,1))", "-fps_mode:v:1", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/second.raw"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/first.raw"), Buffer.from([40, 120]));
  assert.deepEqual(volume.readFileSync("/second.raw"), Buffer.from([40, 120, 120]));
});
