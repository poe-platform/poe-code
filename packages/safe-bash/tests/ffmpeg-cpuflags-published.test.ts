import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg 7.0.2 inputs and outputs; these neutral fixtures establish
// scalar-option acceptance, not vector instructions or host CPU capabilities.
for (const command of ["ffmpeg", "ffprobe"] as const) {
  test(`bundled ${command} accepts -cpuflags 0 and preserves ordinary media output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = command === "ffmpeg"
      ? Buffer.from(Array.from({ length: 192 }, (_, i) => i % 96))
      : Buffer.concat([
        Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
        Buffer.from(Array.from({ length: 8448 }, (_, i) => i % 256))
      ]);
    await writeFuseFile(fs, "/in", input);
    const args = command === "ffmpeg"
      ? ["-y", "-cpuflags", "0", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
        "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"]
      : ["-v", "error", "-cpuflags", "0", "-show_entries", "format=duration", "-of", "json", "/in"];
    const create = command === "ffmpeg" ? createFfmpegCommand : createFfprobeCommand;
    let stdout = "", stderr = "", reserved = 0, checks = 0;
    const context = {
      command, args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
    };
    const result = await create().execute(context);
    assert.equal(result.exitCode, 0, stderr);
    if (command === "ffmpeg") {
      assert.equal(stdout, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    } else {
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), { format: { duration: "0.528000" } });
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);

    stderr = "";
    const limited = await create({ limits: command === "ffmpeg"
      ? { maxFileBytes: 100 } : { maxOutputBytes: 10 } }).execute(context);
    assert.notEqual(limited.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
    assert.equal(reserved, 0);

    const reason = new Error("cancel scalar media request");
    await assert.rejects(async () => create().execute({ ...context, signal: AbortSignal.abort(reason) }), error => error === reason);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
  });
}
