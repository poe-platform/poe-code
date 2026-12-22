import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-overlay-auto.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: six main frames and five marker frames at 4 fps.
// Auto and explicit 420/422 formats align odd/negative coordinates before clipping.
for (const fixture of fixtures) {
  test(`bundled overlay matches the recorded chroma grid: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const overlay = inflateSync(Buffer.from(fixture.overlay, "base64"));
    const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", overlay);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length, "all six main frames survive");
    assert.deepEqual(output, expected);
    const frameBytes = output.length / 6;
    assert.deepEqual(output.subarray(5 * frameBytes), output.subarray(4 * frameBytes, 5 * frameBytes),
      "repeat the final secondary frame after its EOF");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), overlay);
    assert.ok(peak > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const format of ["rgba", "yuva444p"]) {
  for (const position of [-1, 3]) {
    test(`bundled overlay auto keeps unit steps for ${format} at ${position}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const planar = format === "yuva444p";
      const input = planar
        ? Buffer.concat([Buffer.alloc(96, 16), Buffer.alloc(192, 128), Buffer.alloc(96, 255)])
        : Buffer.from("000000ff".repeat(96), "hex");
      const overlay = planar
        ? Buffer.concat([Buffer.alloc(16, 235), Buffer.alloc(32, 128), Buffer.alloc(16, 255)])
        : Buffer.alloc(64, 255);
      const expected = Buffer.from(input);
      for (let y = Math.max(0, position); y < position + 4; y++) {
        for (let x = Math.max(0, position); x < position + 4; x++) {
          if (planar) expected[y * 12 + x] = 235;
          else expected.fill(255, (y * 12 + x) * 4, (y * 12 + x + 1) * 4);
        }
      }
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", overlay);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error",
          "-f", "rawvideo", "-pixel_format", format, "-video_size", "12x8", "-framerate", "4", "-i", "/in",
          "-f", "rawvideo", "-pixel_format", format, "-video_size", "4x4", "-framerate", "4", "-i", "/in2",
          "-filter_complex", `[0:v][1:v]overlay=x=${position}:y=${position}:format=auto[out]`,
          "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    });
  }
}

test("bundled overlay auto rejects memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[2]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  await writeFuseFile(fs, "/in2", inflateSync(Buffer.from(fixture.overlay, "base64")));
  const reason = new Error("overlay memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled overlay auto stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[2]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    await writeFuseFile(fs, "/in2", inflateSync(Buffer.from(fixture.overlay, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop overlay: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
