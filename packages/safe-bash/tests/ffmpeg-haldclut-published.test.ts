import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-haldclut.json" with { type: "json" };

const cases = recorded.cases.map(entry => ({
  ...entry, width: 8, height: 8,
  input: Buffer.from(recorded.inputHex, "hex"), clut: Buffer.from(recorded.clutHex, "hex")
}));

// Native FFmpeg 7.0.2 agrees exactly with swapping red and blue at these cube nodes.
for (const [width, height, frames, sha256] of [
  [8, 8, 4, "5235176bf08eee8569f4e583780f729ad8008866be06ace15c4ba95d94996b10"],
  [32, 24, 4, "c99f39a8d2bc517d04445e32d7f64e45eeac045bd3efc65081940568001cca3b"],
  [32, 24, 12, "aa7d814ea38905bf2f9686a4eb827120f15405e10f101288e606b2402b7d9b7b"]
] as const) {
  const input = Buffer.alloc(width * height * frames * 3);
  for (let frame = 0; frame < frames; frame++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        input.set([(x + frame) % 4 * 85, (y + frame) % 4 * 85, (x + y + frame) % 4 * 85],
          ((frame * height + y) * width + x) * 3);
      }
    }
  }
  const clut = Buffer.from(Array.from({ length: frames * 8 * 8 * 3 }, (_, i) => {
    const node = Math.floor(i / 3) % 64;
    return (i % 3 === 0 ? Math.floor(node / 16) : i % 3 === 1 ? Math.floor(node / 4) % 4 : node % 4) * 85;
  }));
  cases.push({ filter: "haldclut=interp=nearest", clutRate: "4", width, height,
    input, clut, bytes: input.length, sha256 });
}

for (const entry of cases) {
  test(`bundled ${entry.filter}, CLUT ${entry.clutRate} fps, ${entry.width}x${entry.height}, ${entry.bytes} bytes`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", entry.input);
    await writeFuseFile(fs, "/in2", entry.clut);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", `${entry.width}x${entry.height}`, "-framerate", "4", "-i", "/in",
        "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "8x8",
        "-framerate", entry.clutRate, "-i", "/in2",
        "-filter_complex", `[0:v][1:v]${entry.filter}[out]`, "-map", "[out]",
        "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, entry.bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), entry.sha256);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
