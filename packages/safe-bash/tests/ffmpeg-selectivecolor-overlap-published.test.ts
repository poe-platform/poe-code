import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-selectivecolor-overlap.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: three RGBA frames at 3 fps. Each pair keeps a
// second range enabled, exposing sequential adjustments and combined rounding.
for (const recording of fixture.cases) {
  test(`bundled selectivecolor accumulates overlapping ${recording.range} corrections`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.input, "base64");
    await writeFuseFile(fs, "/in", input);
    assert.notEqual(recording.active, recording.baseline);
    for (const [filter, expected] of [
      ["null", input],
      [recording.baselineFilter, Buffer.from(recording.baseline, "base64")],
      [recording.activeFilter, Buffer.from(recording.active, "base64")]
    ] as const) {
      let stderr = "", reserved = 0, reservations = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
          "-video_size", fixture.size, "-framerate", "3", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reservations++; reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, expected, filter);
      assert.equal(output.length, input.length);
      for (let offset = 3; offset < input.length; offset += 4) assert.equal(output[offset], input[offset]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(reservations > 0);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    }
  });
}

for (const stop of ["memory", "cpu", "cancel"]) {
  test(`bundled overlapping selectivecolor honors ${stop} refusal`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.input, "base64"));
    const controller = new AbortController();
    const reason = new Error(`stop overlapping selectivecolor: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo",
        "-pixel_format", "rgba", "-video_size", fixture.size, "-framerate", "3", "-i", "/in",
        "-vf", fixture.cases[0]!.activeFilter, "-fps_mode", "passthrough", "-pix_fmt", "rgba",
        "-bitexact", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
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
