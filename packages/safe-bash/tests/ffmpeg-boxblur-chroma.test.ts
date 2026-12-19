import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-boxblur-gray.json" with { type: "json" };

// Four frames at 4 fps; exact FFmpeg 5.1.4 (@ffmpeg/core 0.12.10) reference bytes.
async function run(size: string, input: Buffer, filter: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return { ...result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

for (const { size, inputHex, expectedHex } of fixtures) {
  for (const options of [
    "1:1", "1:1:1:1", "lr=1:lp=1:cr=2:cp=3",
    "luma_radius=1:luma_power=1:chroma_radius=0:chroma_power=0"
  ]) {
    test(`bundled boxblur accepts grayscale chroma settings at ${size}: ${options}`, async () => {
      const input = Buffer.from(inputHex, "hex");
      const result = await run(size, input, `boxblur=${options}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.output.length, input.length);
      assert.deepEqual(result.output, Buffer.from(expectedHex, "hex"));
    });
  }
}

const { size, inputHex, expectedHex } = fixtures[0]!;
const input = Buffer.from(inputHex, "hex");

test("bundled boxblur preserves frame timing with grayscale chroma options", async () => {
  const result = await run(size, input, "boxblur=1:1:1:1:enable='eq(t,0.25)'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const expected = Buffer.from(input);
  Buffer.from(expectedHex, "hex").copy(expected, 64, 64, 128);
  assert.deepEqual(result.output, expected);
});

for (const options of ["1:1:1:-2", "lr=1:lp=1:cp=2147483648", "lr=1:lp=1:unknown=1"]) {
  test(`bundled boxblur rejects invalid options: ${options}`, async () => {
    const result = await run(size, input, `boxblur=${options}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("boxblur"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
