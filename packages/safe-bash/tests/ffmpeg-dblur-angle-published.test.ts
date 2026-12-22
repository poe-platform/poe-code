import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-dblur-angle.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: two YUV444P color frames, angles 0 and 60 at the default radius.
for (const fixture of fixtures) {
  test(`bundled dblur rotates directional blur from 0 to 60 degrees at ${fixture.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
    await writeFuseFile(fs, "/in", input);
    const outputs: Buffer[] = [];
    for (const recording of [{ filter: "null", outputDeflate: fixture.inputDeflate }, ...fixture.outputs]) {
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-vf", recording.filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, inflateSync(Buffer.from(recording.outputDeflate, "base64")), recording.filter);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    const changed = outputs[1]!.reduce((count, byte, index) => count + Number(byte !== outputs[2]![index]), 0);
    assert.equal(changed, fixture.size === "32x32" ? 5991 : 9209);
  });
}

for (const stop of ["memory", "budget", "cancel"]) {
  test(`bundled dblur honors ${stop} limits and releases reservations`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
    const controller = new AbortController(), reason = new Error(`stop dblur: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo",
        "-pixel_format", "yuv444p", "-video_size", fixture.size, "-framerate", "4", "-i", "/in",
        "-vf", "dblur=angle=60", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") {
          assert.ok(bytes >= 512 * 1024 * 1024, "admits the bounded runtime heap before allocation");
          throw reason;
        }
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(allocations, 0);
    assert.equal(reserved, 0);
  });
}
