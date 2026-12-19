import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from("437dc10f67c935ab2bb549e78f41fdc3936d513f3739455b7ba5d9175fb10d73e35de16f07a9550bcb9569472f211d23", "hex");

for (const entrypoint of ["-vf", "-filter_complex"]) {
  for (const filter of ["format=color_ranges=unknown", "format=pix_fmts=yuv444p:color_ranges=unknown",
    ...(entrypoint === "-vf" ? ["null", "format=pix_fmts=yuv444p",
      "format=color_ranges=pc|unknown", "format=color_ranges=tv|pc|unknown"] : [])]) {
    it(`${entrypoint} ${filter} preserves unknown-range YUV samples`, async () => {
      const result = await convert(entrypoint, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, input);
    });
  }

  for (const ranges of entrypoint === "-vf" ? ["bogus", "unknown|bogus", "bogus|unknown"] : ["unknown|bogus"]) {
    it(`${entrypoint} rejects invalid color range ${ranges}`, async () => {
      const result = await convert(entrypoint, `format=color_ranges=${ranges}`);
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /Invalid argument/);
    });
  }
}

// Black/white RGB has exact luma endpoints and neutral chroma in either range.
for (const [range, black, white] of [["tv", 16, 235], ["pc", 0, 255]] as const) {
  it(`negotiates ${range} YUV range when converting RGB`, async () => {
    const rgb = Buffer.from(Array.from({ length: 16 }, (_, i) => Array(3).fill(i % 2 * 255)).flat());
    const result = await convert("-vf", `format=color_ranges=${range}:pix_fmts=yuv444p`, rgb, "rgb24");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from([
      ...Array.from({ length: 16 }, (_, i) => i % 2 ? white : black), ...Array(32).fill(128)
    ]));
  });
}

async function convert(entrypoint: string, filter: string, bytes = input, pixelFormat = "yuv444p") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", bytes);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat,
        "-video_size", "4x4", "-framerate", "1", "-i", "/in", entrypoint, filter,
        "-pix_fmt", "yuv444p", "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr,
      output: result.exitCode === 0 ? Buffer.from(await readFuseFile(fs, "/out")) : undefined };
  } finally {
    await fs.destroy();
  }
}
