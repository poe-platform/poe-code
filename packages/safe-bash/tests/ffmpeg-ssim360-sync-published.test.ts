import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-ssim360-sync.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 inputs: four main frames at 4 fps and four references at 3 fps.
for (const fixture of fixtures) {
  test(`bundled SSIM360 selects ${fixture.mode} references at ${fixture.width}x${fixture.height}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const { width, height } = fixture, size = width * height;
    const inputs = [false, true].map(reference => Buffer.from(Array.from({ length: size * 3 * 4 }, (_, i) => {
      const x = i % width, y = Math.floor(i / width) % height;
      const plane = Math.floor(i / size) % 3, frame = Math.floor(i / (size * 3));
      const delta = reference && (x + y + plane + frame) % 4 ?
        (y >= height / 2 ? 36 + 7 * plane : 9 + 3 * plane + 9 * frame) : 0;
      return 16 + (13 * x + 29 * y + 23 * plane + 11 * frame + delta) % 215;
    })));
    for (const [index, hash] of [fixture.inputSha256, fixture.referenceSha256].entries()) {
      assert.equal(createHash("sha256").update(inputs[index]!).digest("hex"), hash);
    }
    await writeFuseFile(fs, "/in", inputs[0]!);
    await writeFuseFile(fs, "/in2", inputs[1]!);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", ...["/in", "/in2"].flatMap((path, index) => ["-f", "rawvideo",
        "-pixel_format", "yuv444p", "-video_size", `${width}x${height}`, "-framerate", index ? "3" : "4", "-i", path]),
      "-filter_complex", `[0:v][1:v]ssim360=stats_file=stats:use_tape=1:ts_sync_mode=${fixture.mode}[out]`,
      "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "framecrc", "/out"],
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
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), fixture.framecrc);
    const actualRows = Buffer.from(await readFuseFile(fs, "/stats")).toString().trimEnd().split("\n");
    const expectedRows = fixture.stats!.trimEnd().split("\n");
    assert.equal(actualRows.length, expectedRows.length);
    for (const [row, expectedRow] of expectedRows.entries()) {
      const actual = actualRows[row]!.split(" "), expected = expectedRow.split(" ");
      assert.equal(actual.length, expected.length);
      for (const [index, field] of expected.entries()) {
        if (index >= 1 && index <= 3) {
          const [channel, value] = actual[index]!.split(":"), [expectedChannel, expectedValue] = field.split(":");
          assert.equal(channel, expectedChannel);
          // Native and Wasm libm differ slightly in float spherical coordinates.
          // Keep the established component tolerance; n, All, dB and packets stay exact.
          assert.ok(Math.abs(Number(value) - Number(expectedValue)) <= 0.00003,
            `${channel}: ${value} != ${expectedValue}`);
        } else assert.equal(actual[index], field);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), inputs[0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), inputs[1]);
    assert.ok(peak >= 512 * 1024 * 1024, "admits runtime memory including tape scratch and reports");
    assert.ok(checks > 1, "checks execution budget during processing");
    assert.equal(reserved, 0);
  });
}
