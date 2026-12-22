import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.concat([[16, 128, 128], [235, 128, 128], [91, 83, 184], [140, 176, 95]]
  .flatMap(frame => frame.map(value => Buffer.alloc(16, value))));
const inputArgs = ["-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "4x4", "-framerate", "4"];
const outputArgs = ["-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"];
// Solid-frame RGBA pixels recorded with FFmpeg 7.0.2, for both scale=iw:ih and null.
const pixels = {
  bt470bg: [[0, 0, 0, 255], [255, 255, 255, 255], [177, 59, 0, 255], [92, 152, 241, 255]],
  bt709: [[0, 0, 0, 255], [255, 255, 255, 255], [188, 67, 0, 255], [85, 152, 246, 255]],
  bt2020nc: [[0, 0, 0, 255], [255, 255, 255, 255], [181, 59, 0, 255], [89, 157, 247, 255]]
};

async function check(args: string[], matrix: keyof typeof pixels) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", ...args, ...outputArgs], fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const expected = Buffer.concat(pixels[matrix].map(pixel => Buffer.from(Array.from({ length: 16 }, () => pixel).flat())));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally { await fs.destroy(); }
}

for (const filter of ["scale=iw:ih", "null"]) {
  for (const matrix of ["bt470bg", "bt709", "bt2020nc"] as const) {
    test(`bundled ffmpeg applies input ${matrix} to every YUV444P frame with ${filter}`, async () => {
      await check([...inputArgs, "-colorspace", matrix, "-i", "/in", "-vf", filter], matrix);
    });
  }
  test(`bundled ffmpeg retains the default input matrix with ${filter}`, async () => {
    await check([...inputArgs, "-i", "/in", "-vf", filter], "bt470bg");
  });
}

test("bundled ffmpeg scopes input colorspace to the selected input", async () => {
  const args = [...inputArgs, "-colorspace", "bt709", "-i", "/in", ...inputArgs, "-i", "/in"];
  await check([...args, "-map", "0:v"], "bt709");
  await check([...args, "-map", "1:v"], "bt470bg");
});

test("bundled ffmpeg keeps output colorspace separate from input conversion", async () => {
  await check([...inputArgs, "-i", "/in", "-colorspace", "bt709"], "bt470bg");
  await check([...inputArgs, "-colorspace", "bt709", "-i", "/in", "-colorspace", "bt470bg"], "bt709");
});

test("bundled ffmpeg applies input colorspace to matching video stream specifiers", async () => {
  await check([...inputArgs, "-colorspace:v:0", "bt709", "-i", "/in"], "bt709");
  await check([...inputArgs, "-colorspace:v:1", "bt709", "-i", "/in"], "bt470bg");
});
