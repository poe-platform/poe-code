import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-paletteuse.json" with { type: "json" };

const cases = recorded.cases.map(entry => ({
  ...entry, width: 8, height: 8, format: "rgba",
  input: Buffer.from(recorded.inputHex, "hex"), palette: Buffer.from(recorded.paletteHex, "hex")
}));

// Every input color is in the supplied palette; native FFmpeg preserves these bytes.
for (const [width, height, frames] of [[8, 8, 4], [32, 24, 4], [32, 24, 12]]) {
  const input = Buffer.alloc(width! * height! * frames! * 3);
  for (let frame = 0; frame < frames!; frame++) {
    for (let y = 0; y < height!; y++) {
      for (let x = 0; x < width!; x++) {
        input.set([(x + frame) % 4 * 85, (y + frame) % 4 * 85, (x + y + frame) % 4 * 85],
          ((frame * height! + y) * width! + x) * 3);
      }
    }
  }
  const palette = Buffer.from(Array.from({ length: frames! * 16 * 16 * 3 }, (_, i) => {
    const color = Math.floor(i / 3) % 64;
    return (i % 3 === 0 ? color % 4 : i % 3 === 1 ? Math.floor(color / 4) % 4 : Math.floor(color / 16)) * 85;
  }));
  cases.push({ filter: "paletteuse=dither=none", width: width!, height: height!, format: "rgb24", input, palette,
    bytes: input.length, sha256: createHash("sha256").update(input).digest("hex") });
}

for (const entry of cases) {
  test(`bundled ${entry.filter}, ${entry.width}x${entry.height}, ${entry.bytes} bytes`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", entry.input);
    await writeFuseFile(fs, "/in2", entry.palette);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", entry.format,
        "-video_size", `${entry.width}x${entry.height}`, "-framerate", "4", "-i", "/in",
        "-f", "rawvideo", "-pixel_format", entry.format, "-video_size", "16x16",
        "-framerate", "4", "-i", "/in2",
        "-filter_complex", `[0:v][1:v]${entry.filter}[out]`, "-map", "[out]",
        "-fps_mode", "passthrough", "-pix_fmt", entry.format, "-bitexact", "-f", "rawvideo", "/out"],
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
