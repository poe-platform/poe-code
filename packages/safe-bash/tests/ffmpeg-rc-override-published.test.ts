import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: eight 32x32 YUV420P frames at 5 fps, MPEG-4/AVI at 4 kbit/s.
// Positive quantizers and negative quality factors affect encoded packets and decoded pixels.
// Compare those effects within the bundled encoder; its version changes exact packet bytes.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-rc-override.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { args: string[]; stream: { codec_name: string; width: number; height: number; pix_fmt: string };
    packetSizes: number[] }[];
};

test("bundled ffmpeg applies rc_override quantizers and quality factors to MPEG-4 encoding", async t => {
  const outputs: Uint8Array[] = [], decodedFrames: Uint8Array[] = [], payloadSizes: number[] = [];
  for (const reference of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "", checks = 0, reserved = 0;
    const context = { command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } } };
    const result = await createFfmpegCommand().execute({ ...context, args: reference.args });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.equal(reserved, 0);
    outputs.push(await readFuseFile(fs, "/out"));
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-show_packets", "-show_entries", "stream=codec_name,width,height,pix_fmt:packet=size", "-of", "json", "/out"] });
    assert.equal(probe.exitCode, 0, stderr);
    const metadata = JSON.parse(stdout) as { streams: unknown[]; packets: { size: string }[] };
    assert.deepEqual(metadata.streams, [reference.stream]);
    assert.equal(metadata.packets.length, reference.packetSizes.length);
    payloadSizes.push(metadata.packets.reduce((sum, packet) => sum + Number(packet.size), 0));
    const decoded = await createFfmpegCommand().execute({ ...context,
      args: ["-v", "error", "-i", "/out", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/decoded"] });
    assert.equal(decoded.exitCode, 0, stderr);
    const pixels = await readFuseFile(fs, "/decoded");
    assert.equal(pixels.length, input.length);
    decodedFrames.push(pixels);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
    if (reference === fixture.cases[0]) {
      // Two adjacent inclusive ranges must apply the same quantizer as 0..7.
      const splitArgs = reference.args.map(arg => arg === "-rc_override" ? "-rc_override:v:0"
        : arg === "0,7,236" ? "0,3,236/4,7,236" : arg);
      const split = await createFfmpegCommand().execute({ ...context, args: ["-y", ...splitArgs] });
      assert.equal(split.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/out"), outputs[0]);
      assert.equal(reserved, 0);
    }
  }
  for (const [left, right] of [[0, 1], [2, 3], [0, 4], [1, 4], [2, 4], [3, 4]] as const) {
    assert.notDeepEqual(outputs[left], outputs[right], "overrides change encoded bytes");
    assert.notDeepEqual(decodedFrames[left], decodedFrames[right], "overrides change decoded pixels");
    const nativeLeft = fixture.cases[left]!.packetSizes.reduce((sum, size) => sum + size, 0);
    const nativeRight = fixture.cases[right]!.packetSizes.reduce((sum, size) => sum + size, 0);
    assert.equal(Math.sign(payloadSizes[left]! - payloadSizes[right]!), Math.sign(nativeLeft - nativeRight),
      "override packet sizes follow the recorded rate-control effect");
  }
});

test("bundled ffmpeg admits neutral rc_override entries without changing encoded bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = readFileSync(new URL("./fixtures/ffmpeg-force-key-frames.yuv", import.meta.url));
  await writeFuseFile(fs, "/in", input);
  let control: Uint8Array | undefined;
  for (const value of [undefined, "0,7,2", "0,7,20"]) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs, cwd: "/", env: {},
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-framerate", "5", "-i", "/in", "-c:v", "mpeg4", ...(value ? ["-rc_override", value] : []),
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "avi", "/out"],
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    if (control) assert.deepEqual(output, control);
    else control = output;
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});

test("bundled ffmpeg rejects malformed rc_override entries", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  for (const value of ["0,7", "0,7,236/invalid"]) {
    let stderr = "";
    const args = fixture.cases[0]!.args.map(arg => arg === "0,7,236" ? value : arg);
    const result = await createFfmpegCommand().execute({ command: "ffmpeg", args: ["-y", ...args],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 234, stderr);
    assert.ok(stderr.includes("error parsing rc_override"), stderr);
  }
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled ffmpeg rc_override honors ${stop} during encoding`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const args = ["-stream_loop", "-1", ...fixture.cases[0]!.args.slice(0, -1), "pipe:1"];
    const controller = new AbortController(), reason = new Error(`stop rate control: ${stop}`);
    let reserved = 0, outputBytes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        outputBytes += bytes.length;
        // Pass the AVI header before interrupting encoded packet output.
        if (stop === "cancel" && outputBytes > 8192) controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && outputBytes > 8192) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(outputBytes > 8192);
    assert.equal(reserved, 0);
  });
}

test("bundled ffmpeg rc_override respects memory admission", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
  const reason = new Error("memory budget exhausted");
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-y", ...fixture.cases[0]!.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "keep");
});
