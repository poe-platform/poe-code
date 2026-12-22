import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/ssim360-frame-skip.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings; hashes verify the compact recipe against the captured inputs.
for (const fixture of fixtures) {
  it(`ssim360 frame_skip_ratio=${fixture.skip} retains all ${fixture.width}x${fixture.height} frames`, async t => {
    const { width, height } = fixture;
    const size = width * height;
    const inputs = [false, true].map(reference => Buffer.from(Array.from({ length: size * 3 * 4 }, (_, i) => {
      const x = i % width, y = Math.floor(i / width) % height;
      const plane = Math.floor(i / size) % 3, frame = Math.floor(i / (size * 3));
      return 16 + (13 * x + 29 * y + 23 * plane + 11 * frame +
        (reference && (x + y + plane + frame) % 4 ? (y >= height / 2 ? 36 + 7 * plane : 9 * (frame + 1) + 3 * plane) : 0)) % 215;
    })));
    for (const [index, hash] of [fixture.inputSha256, fixture.referenceSha256].entries()) {
      assert.equal(createHash("sha256").update(inputs[index]!).digest("hex"), hash);
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inputs[0]!);
    await writeFuseFile(fs, "/in2", inputs[1]!);
    let reserved = 0, checks = 0;
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      args: ["-v", "error", ...["/in", "/in2"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", `${width}x${height}`, "-framerate", "4", "-i", path]),
      "-filter_complex", `[0:v][1:v]ssim360=stats_file=stats:use_tape=1:frame_skip_ratio=${fixture.skip}[out]`,
      "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "framecrc", "/out"],
      fs, command: "ffmpeg", cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), fixture.framecrc);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/stats")), fixture.stats);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), inputs[0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), inputs[1]);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
