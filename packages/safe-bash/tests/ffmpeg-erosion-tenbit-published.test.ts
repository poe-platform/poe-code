import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-erosion-tenbit.json" with { type: "json" };

// Complete 8x6 three-frame bytes recorded from FFmpeg 7.0.2.
for (const { format, input, cases } of fixtures) {
  for (const { filter, output } of [...cases, { filter: "null", output: input }]) {
    test(`bundled ${format} preserves 10-bit samples with ${filter}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const bytes = Buffer.from(input, "hex");
      await writeFuseFile(fs, "/in", bytes);
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6",
          "-framerate", "4", "-i", "/in", "-vf", filter, "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(output, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled 10-bit erosion stops on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.input, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop 10-bit erosion: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo", "-pixel_format", fixture.format,
        "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf", fixture.cases[0]!.filter,
        "-pix_fmt", fixture.format, "-bitexact", "-f", "rawvideo", "pipe:1"],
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
      memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
