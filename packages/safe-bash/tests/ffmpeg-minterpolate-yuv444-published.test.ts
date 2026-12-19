import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Six 32x24 frames with distinct, spatially varying full-resolution Y/U/V planes.
// Out-of-range samples expose clipping or an unwanted RGB round trip.
const frames = Array.from({ length: 6 }, (_, frame) => Buffer.from(
  Array.from({ length: 3 * 768 }, (_, sample) =>
    (frame * 67 + Math.floor(sample / 768) * 71 + sample % 768 * 13 + Math.floor(sample % 768 / 32) * 9) % 256)
));
const input = Buffer.concat(frames);

// Recorded FFmpeg 7.0.2 outputs for this input, including default scene detection.
for (const [filter, count, hash] of [
  ["minterpolate=fps=25:mi_mode=dup", 5, "0e9128d7bf99e3467b33652944ba10def3d1e798af19631064cdc0e14a2007af"],
  ["minterpolate=fps=50:mi_mode=dup", 9, "ea1661d6a36d6978caf432afafebb5573fbf22ebd37780d97d7545cf1757c354"],
  ["minterpolate=fps=50:mi_mode=blend", 9, "4138ce135cfee61411fd5a82be13e16030e2bed4cc0f54fcff98f5a7984e4a9e"]
] as const) {
  it(`bundled ffmpeg retains every YUV444P plane for ${filter}`, async () => {
    const output = await interpolate(filter);
    assert.equal(output.length, count * 32 * 24 * 3);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

for (const scene of ["none", "fdiff:scd_threshold=100"]) {
  it(`bundled ffmpeg blends full-resolution YUV444P samples with scd=${scene}`, async () => {
    const output = await interpolate(`minterpolate=fps=50:mi_mode=blend:scd=${scene}`);
    const expected = frames.slice(0, 4).flatMap((left, index) => [left,
      Buffer.from(left.map((value, sample) => Math.floor((value + frames[index + 1]![sample]! + 1) / 2)))
    ]);
    expected.push(frames[4]!);
    assert.deepEqual(output, Buffer.concat(expected));
  });
}

async function interpolate(filter: string): Promise<Buffer> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "32x24", "-framerate", "25", "-i", "/in",
        "-vf", filter, "-vsync", "0", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}
