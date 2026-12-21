import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2, one filter thread: complete GBRP output from identical
// four-frame clips, at 4 fps, duration=1, offset=0. Registers 0 and 3 agree.
const recorded = [
  [4, "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f30"],
  [6, "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f606162636465666768696a6b6c"],
  [8, "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f606162636465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0"]
] as const;

for (const [size, hex] of recorded) {
  for (const register of [0, 3]) {
    test(`custom xfade evaluates register ${register} in negotiated plane order at ${size}x${size}`, async () => {
      assert.deepEqual(await run("gbrp", 3, size, `st(${register},ld(${register})+1)`), Buffer.from(hex, "hex"));
    });
  }
}

for (const [format, planes] of [["gray", 1], ["gbrp", 3], ["gbrap", 4]] as const) {
  test(`custom xfade preserves state across ${format} samples and frames`, async () => {
    const expected = Buffer.from(Array.from({ length: 2 * 16 * planes }, (_, i) => i + 1));
    assert.deepEqual(await run(format, planes, 4, "st(0,ld(0)+1)", 2), expected);
  });

  test(`custom xfade keeps stateless ${format} plane coordinates`, async () => {
    const expected = Buffer.from(Array.from({ length: 16 * planes }, (_, i) => i + 1));
    assert.deepEqual(await run(format, planes, 4, "X+Y*W+PLANE*W*H+1"), expected);
  });
}

test("custom xfade preserves authored alpha samples", async () => {
  const expected = Buffer.from(Array.from({ length: 64 }, (_, i) =>
    (47 * Math.floor(i / 16) + 3 * (i % 16)) % 256));
  assert.deepEqual(await run("gbrap", 4, 4, "A"), expected);
});

async function run(format: string, planes: number, size: number, expression: string, frames = 1) {
  const inputs = [0, 1].map(input => {
    const frame = Buffer.from(Array.from({ length: size * size * planes }, (_, i) =>
      (61 * input + 47 * Math.floor(i / (size * size)) + 3 * (i % (size * size))) % 256));
    return Buffer.concat([frame, frame, frame, frame]);
  });
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/a", inputs[0]!);
    await writeFuseFile(fs, "/b", inputs[1]!);
    const options = ["-f", "rawvideo", "-pixel_format", format, "-video_size", `${size}x${size}`, "-framerate", "4"];
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      args: ["-v", "error", "-filter_complex_threads", "1", ...options, "-i", "/a", ...options, "-i", "/b",
        "-filter_complex", `[0:v][1:v]xfade=transition=custom:duration=1:offset=0:expr='${expression}'`,
        "-frames:v", String(frames), "-pix_fmt", format, "-f", "rawvideo", "/out"],
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}
