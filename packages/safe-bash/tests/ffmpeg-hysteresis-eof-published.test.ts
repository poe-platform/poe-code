import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-hysteresis-eof.json" with { type: "json" };

// FFmpeg 7.0.2: six primary frames at 4 fps, two secondary frames at 3 fps.
// The merged timestamps produce seven frames when repeating and three when
// stopping at secondary EOF. Both outputs have the same byte-exact prefix.
for (const fixture of fixtures) {
  for (const option of ["eof_action=repeat", "shortest=0", "eof_action=endall", "shortest=1"]) {
    test(`bundled hysteresis ${fixture.size}x${fixture.size} ${option} preserves samples and frame order`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      const second = Buffer.from(fixture.secondHex, "hex");
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", second);
      const stop = option === "eof_action=endall" || option === "shortest=1";
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: [
          "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${fixture.size}x${fixture.size}`,
          "-framerate", "4", "-i", "/in",
          "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${fixture.size}x${fixture.size}`,
          "-framerate", "3", "-i", "/in2", "-filter_complex", `[0:v][1:v]hysteresis=threshold=60:${option}`,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"
        ],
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
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(stop ? fixture.stopHex : fixture.repeatHex, "hex"));
      assert.equal(output.length, (stop ? 3 : 7) * fixture.size * fixture.size * 3);
      assert.deepEqual(output.subarray(0, fixture.stopHex.length / 2), Buffer.from(fixture.stopHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
      assert.ok(peak >= 512 * 1024 * 1024, "reserves the bounded runtime heap before decoding");
      assert.ok(checks > 1, "checks the execution budget while running");
      assert.equal(reserved, 0, "releases runtime memory");
    });
  }
}

for (const stop of [false, true]) {
  test(`bundled hysteresis ${stop ? "endall" : "repeat"} preserves passthrough timestamps`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: [
        "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "8x8", "-framerate", "4", "-i", "/in",
        "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "8x8", "-framerate", "3", "-i", "/in2",
        "-filter_complex", `[0:v][1:v]hysteresis=threshold=60:eof_action=${stop ? "endall" : "repeat"}`,
        "-fps_mode", "passthrough", "-enc_time_base", "1:12", "-pix_fmt", "yuv444p", "-f", "framecrc", "/out"
      ],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
    assert.ok(lines.includes("#tb 0: 1/12"));
    // Union of 4 fps primary and 3 fps secondary timestamps, with the last
    // secondary timestamp (4/12) ending both streams when endall is selected.
    const timestamps = stop ? [0, 3, 4] : [0, 3, 4, 6, 9, 12, 15];
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => {
      const fields = line.split(",").map(Number);
      return [fields[1], fields[2]];
    }), timestamps.map(pts => [pts, pts]));
  });
}

for (const failure of ["memory", "cancel", "work"]) {
  test(`bundled hysteresis propagates ${failure} rejection and retires its memory`, async t => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
    const reason = new Error(`hysteresis ${failure} stopped`);
    let reserved = 0, writes = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: [
        "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "8x8", "-framerate", "4", "-i", "/in",
        "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "8x8", "-framerate", "3", "-i", "/in2",
        "-filter_complex", "[0:v][1:v]hysteresis=threshold=60:eof_action=endall",
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "pipe:1"
      ],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write() {
        writes++;
        if (failure === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (failure === "work" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes >= 512 * 1024 * 1024);
        if (failure === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    }), error => error === reason);
    assert.equal(reserved, 0);
    if (failure === "memory") assert.equal(writes, 0);
    else assert.ok(writes > 0, "stops after frame production has started");
  });
}
