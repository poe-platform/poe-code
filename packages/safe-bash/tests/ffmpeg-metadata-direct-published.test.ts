import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-metadata-direct.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 inputs, report and direct write lengths. No native tracing at runtime.
for (const { size, input: compressed } of fixture.inputs) {
  for (const direct of [0, 1]) {
    test(`bundled video metadata direct=${direct} matches recorded write boundaries at ${size}`, async t => {
      const fs = createMemoryFuseFileSystem();
      const input = inflateSync(Buffer.from(compressed, "base64"));
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/stats", new TextEncoder().encode("KEEP"));
      const { ino: stats } = await fs.lookup(fs.root, new TextEncoder().encode("stats"));
      t.after(async () => { await fs.forget(stats, 1); await fs.destroy(); });
      const lengths: number[] = [];
      const write = fs.write!;
      fs.write = async (ino, fh, offset, bytes, options) => {
        if (ino === stats) {
          assert.ok(lengths.length < fixture.writes.length, "bounded report write observer");
          lengths.push(bytes.length);
        }
        return write(ino, fh, offset, bytes, options);
      };
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", size,
          "-framerate", "4", "-i", "/in", "-vf",
          `metadata=mode=add:key=sample:value=11,metadata=mode=print:file=/stats:direct=${direct}`,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(lengths, direct ? fixture.writes : [Buffer.byteLength(fixture.report)]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/stats")), fixture.report);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    });
  }
}

for (const stop of ["cancel", "file limit"]) {
  test(`bundled direct metadata stops before the next write on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputs[0]!.input, "base64")));
    const controller = new AbortController();
    const reason = new Error("stop after the first metadata header");
    let writes = 0, reserved = 0, peak = 0, stderr = "";
    const write = fs.write!;
    fs.write = async (ino, fh, offset, bytes, options) => {
      assert.equal(++writes, 1, "no transfer after cancellation or exhausted file budget");
      assert.equal(bytes.length, fixture.writes[0]);
      assert.equal(new TextDecoder().decode(bytes), fixture.report.slice(0, fixture.writes[0]));
      const count = await write(ino, fh, offset, bytes, options);
      if (stop === "cancel") controller.abort(reason);
      return count;
    };
    const result = Promise.resolve(createFfmpegCommand({
      limits: stop === "file limit" ? { maxFileBytes: fixture.writes[0]! } : {}
    }).execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "8x8",
        "-framerate", "4", "-i", "/in", "-vf",
        "metadata=mode=add:key=sample:value=11,metadata=mode=print:file=/stats:direct=1",
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    }));
    if (stop === "cancel") await assert.rejects(result, error => error === reason);
    else {
      assert.equal((await result).exitCode, 1);
      assert.ok(stderr.includes("Media file write limit exceeded"), stderr);
    }
    assert.equal(writes, 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
