import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-ciescope-rgb24.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 RGB24 output after converting the high-depth chart.
// Inputs cover UCS/xyY coordinates, contrast, filled charts and their outlines.
for (const { size, inputHex, outputs } of recordings) {
  for (const output of outputs) {
    const { filter, framecrc } = output;
    const sha256 = "sha256" in output ? output.sha256 : undefined;
    const pixels = "pixels" in output ? output.pixels : undefined;
    for (const format of sha256 ? ["framecrc", "rawvideo"] : ["framecrc"]) {
      test(`bundled ciescope ${size}x${size} ${filter} matches ${format}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.from(inputHex, "hex");
        await writeFuseFile(fs, "/in", input);
        let stderr = "", checks = 0, reserved = 0, peak = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
            "-video_size", `${size}x${size}`, "-framerate", "3", "-i", "/in", "-vf", filter,
            "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", format, "/out"],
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
        if (format === "framecrc") assert.equal(output.toString(), framecrc);
        else {
          assert.equal(output.length, 256 * 256 * 3);
          assert.equal(createHash("sha256").update(output).digest("hex"), sha256);
          for (const { x, y, rgb } of pixels!) {
            const offset = (y * 256 + x) * 3;
            assert.equal(output.subarray(offset, offset + 3).toString("hex"), rgb, `pixel (${x},${y})`);
          }
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1);
        assert.ok(peak >= 512 * 1024 * 1024);
        assert.equal(reserved, 0);
      });
    }
  }
}

for (const stop of ["memory", "budget", "cancel"]) {
  test(`bundled ciescope respects ${stop} without leaking reservations`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = recordings[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop ciescope: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
      construct(target, args) { allocations++; return Reflect.construct(target, args); }
    }));
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo",
        "-pixel_format", "rgb24", "-video_size", `${fixture.size}x${fixture.size}`, "-framerate", "3",
        "-i", "/in", "-vf", fixture.outputs[0]!.filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(allocations, 0);
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), Buffer.from(fixture.inputHex, "hex"));
  });
}
