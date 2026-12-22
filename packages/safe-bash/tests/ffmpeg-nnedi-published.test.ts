import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-nnedi.json" with { type: "json" };

// FFmpeg 7.0.2 recordings. Uniform fields and zero weights check field scheduling
// and reconstruction, not trained prediction accuracy. Inputs have three frames.
for (const row of cases) {
  test(`bundled ${row.filter} at ${row.width}x${row.height}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/in", inflateSync(Buffer.from(row.input, "base64")));
    await writeFuseFile(fs, "/work/weights.bin", new Uint8Array(row.weightsBytes));
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", `${row.width}x${row.height}`, "-framerate", "4", "-i", "in",
        "-vf", row.filter, "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "out"],
      fs, cwd: "/work", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/work/out"));
    assert.deepEqual(output, inflateSync(Buffer.from(row.output, "base64")));
    assert.equal(output.length / (row.width * row.height), row.filter.endsWith("field=tf") || row.filter.endsWith("field=bf") ? 6 : 3);
    assert.ok(peak >= 512 * 1024 * 1024, "reserve the runtime containing coefficients and frame scratch");
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
  });
}

for (const stop of ["memory", "input", "cancel", "budget"]) {
  test(`bundled nnedi enforces ${stop} limits and releases its reservation`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const row = cases[0]!;
    const input = inflateSync(Buffer.from(row.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/weights.bin", new Uint8Array(row.weightsBytes));
    const controller = new AbortController(), reason = new Error(`stop nnedi: ${stop}`);
    let reserved = 0, writes = 0, stderr = "", allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    const execution = Promise.resolve(createFfmpegCommand({
      // Video alone fits: the coefficient file must count toward input admission.
      limits: stop === "input" ? { maxInputBytes: input.length } : {}
    }).execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo",
        "-pixel_format", "gray", "-video_size", `${row.width}x${row.height}`, "-framerate", "4", "-i", "/in",
        "-vf", row.filter, "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes >= 512 * 1024 * 1024);
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    }));
    if (stop === "input") {
      assert.notEqual((await execution).exitCode, 0);
      assert.ok(stderr.includes("input limit exceeded"), stderr);
    } else await assert.rejects(execution, error => error === reason);
    // Infinite input must produce output incrementally and stop at the first write.
    assert.equal(writes, stop === "cancel" || stop === "budget" ? 1 : 0);
    assert.equal(reserved, 0);
    assert.equal(allocations, 0, "admit memory before allocating worker transport");
  });
}
