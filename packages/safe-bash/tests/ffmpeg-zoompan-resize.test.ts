import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// These samples agree in FFmpeg's independently calculated scalar and x86
// swscale paths. The old floating-point resize missed both fixtures.
for (const [width, height, samples] of [
  [16, 16, [[59, 242], [75, 230]]],
  [32, 24, [[318, 37], [333, 20]]]
] as const) {
  test(`bundled zoompan preserves fixed-point bicubic samples from ${width}x${height}`, async () => {
    const frameSize = width * height;
    const input = Buffer.from(Array.from({ length: frameSize * 4 }, (_, i) =>
      (i % width * 17 + Math.floor(i % frameSize / width) * 33 + Math.floor(i / frameSize) * 7) % 256));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs,
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`,
          "-framerate", "4", "-i", "/in", "-vf", "zoompan=z=1.2:d=1:s=16x16:fps=4",
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 4 * 16 * 16);
      assert.deepEqual(samples.map(([index]) => output[index]), samples.map(([, value]) => value));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}

test("bundled zoompan keeps a moving crop's pixels, frame count and timeline without resizing", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = Buffer.from([10, 30, 60, 90, 120, 150, 180, 210]);
    await writeFuseFile(fs, "/in", Buffer.concat([input, input]));
    const errors: Uint8Array[] = [], stdout: Uint8Array[] = [];
    const context = { command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } } };
    const args = ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "4x2", "-framerate", "4",
      "-i", "/in", "-vf", "setpts=PTS+8,zoompan=z=2:x=on:y=0:d=2:s=2x1:fps=4", "-fps_mode", "passthrough", "-pix_fmt", "gray"];
    const command = createFfmpegCommand();
    const pixels = await command.execute({ ...context, args: [...args, "-f", "rawvideo", "/out"] });
    assert.equal(pixels.exitCode, 0, Buffer.concat(errors).toString());
    assert.deepEqual([...await readFuseFile(fs, "/out")], [10, 30, 30, 60, 60, 90, 60, 90]);
    const timing = await command.execute({ ...context, args: [...args, "-f", "framemd5", "-"] });
    assert.equal(timing.exitCode, 0, Buffer.concat(errors).toString());
    const lines = Buffer.concat(stdout).toString().split("\n");
    assert.ok(lines.includes("#tb 0: 1/4"), Buffer.concat(stdout).toString());
    assert.deepEqual(lines.filter(line => line.startsWith("0,")).map(line =>
      line.split(",").slice(1, 5).map(value => Number(value.trim()))),
    [[0, 0, 1, 2], [1, 1, 1, 2], [2, 2, 1, 2], [3, 3, 1, 2]]);
  } finally {
    await fs.destroy();
  }
});

test("bundled zoompan matches recorded FFmpeg RGBA enlargement including border pixels", async t => {
  const { default: reference } = await import("./fixtures/ffmpeg-zoompan-rgba.json", { with: { type: "json" } });
  const input = Buffer.from(Array.from({ length: 8 * 6 * 2 }, (_, index) => {
    const x = index % 8;
    const y = Math.floor(index / 8) % 6;
    const t = Math.floor(index / 48);
    return [20 + 17 * x + 11 * t, 30 + 31 * y, 40 + 13 * (x + y), 255];
  }).flat());
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs,
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x6", "-framerate", "4",
      "-i", "/in", "-vf", "zoompan=z=1:d=1:s=13x9:fps=4", "-fps_mode", "passthrough",
      "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const actual = await readFuseFile(fs, "/out");
  const expected = Buffer.from(reference.outputHex, "hex");
  assert.equal(actual.length, expected.length);
  assert.deepEqual(Buffer.from(actual), expected);
});
