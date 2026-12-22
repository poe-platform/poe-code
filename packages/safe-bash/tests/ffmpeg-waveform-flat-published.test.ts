import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-waveform-flat.json" with { type: "json" };

// Complete FFmpeg 7.0.2 recordings: two 32x8 planar frames at 2 fps.
// Both option spellings produced identical bytes on repeated native runs.
for (const [alias, container] of [["filter", "rawvideo"], ["f", "rawvideo"], ["filter", "yuv4mpegpipe"]] as const) {
  test(`bundled waveform ${alias}=flat preserves native YUV444P samples through EOF (${container})`, async t => {
    const input = Buffer.from(Array.from({ length: 2 * 3 * 32 * 8 }, (_, index) => {
      const frame = Math.floor(index / (3 * 32 * 8));
      const plane = Math.floor(index / (32 * 8)) % 3;
      const y = Math.floor(index / 32) % 8;
      const x = index % 32;
      return (19 + 71 * frame + 67 * plane + 31 * y + 13 * x) % 256;
    }));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "32x8", "-framerate", "2", "-i", "/in", "-vf",
        `waveform=components=7:${alias}=flat`, "-fps_mode", "passthrough",
        "-pix_fmt", "yuv444p", "-bitexact", "-f", container, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    let output = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = inflateSync(Buffer.from(fixtures.yuv444p, "base64"));
    if (container === "yuv4mpegpipe") {
      const headerEnd = output.indexOf(10);
      const header = output.subarray(0, headerEnd).toString().split(" ");
      for (const field of ["YUV4MPEG2", "W32", "H2304", "F2:1", "C444"]) assert.ok(header.includes(field), field);
      const frameBytes = 32 * 2304 * 3;
      let offset = headerEnd + 1;
      const frames: Buffer[] = [];
      for (let frame = 0; frame < 2; frame++) {
        assert.equal(output.subarray(offset, offset + 6).toString(), "FRAME\n");
        offset += 6;
        frames.push(output.subarray(offset, offset + frameBytes));
        offset += frameBytes;
      }
      assert.equal(offset, output.length);
      output = Buffer.concat(frames);
    }
    assert.equal(output.length, 2 * 32 * 2304 * 3);
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
