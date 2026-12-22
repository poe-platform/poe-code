import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-colorize-mix.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: three YUV444P frames per case at 4 fps.
for (const fixture of fixtures) {
  test(`bundled colorize mix=${fixture.mix} matches recorded ${fixture.size} frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.output, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-vf", `colorize=mix=${fixture.mix}`,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, expected);
    const [width, height] = fixture.size.split("x").map(Number);
    const pixels = width! * height!;
    assert.equal(output.length, 3 * 3 * pixels);
    for (let frame = 0; frame < 3; frame++) {
      const start = frame * 3 * pixels;
      for (let pixel = 0; pixel < pixels; pixel++) {
        const sourceY = input[start + pixel]!;
        assert.equal(output[start + pixel], fixture.mix === 0.2
          ? Math.floor((sourceY + 312) / 5) : Math.floor((4 * sourceY + 78) / 5));
      }
      assert.deepEqual(output.subarray(start + pixels, start + 2 * pixels), Buffer.alloc(pixels, 114));
      assert.deepEqual(output.subarray(start + 2 * pixels, start + 3 * pixels), Buffer.alloc(pixels, 183));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "processing consults the caller budget");
    assert.ok(peak >= 512 * 1024 * 1024, "admit the bounded worker heap before processing");
    assert.equal(reserved, 0);
  });
}

for (const stop of ["memory", "cpu", "cancel"]) {
  test(`bundled colorize partial mixing honors ${stop} refusal`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures.at(-1)!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop colorize partial mixing: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo",
        "-pixel_format", "yuv444p", "-video_size", fixture.size, "-framerate", "4", "-i", "/in",
        "-vf", `colorize=mix=${fixture.mix}`, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p",
        "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "cpu" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(allocations, 0);
    assert.equal(reserved, 0);
  });
}
