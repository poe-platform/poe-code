import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 WASM recordings for four 8x6 frames, also reconstructed below
// by copying each Y/U/V/A row. Alpha stays full resolution in YUVA420P.
for (const [format, chromaWidth, chromaHeight, hashes] of [
  ["yuva444p", 8, 6, [
    "3258321d34578bbb9d746bb8b759c5a717175365afbeb99cbeb6fe86d23afe30",
    "8291f2521d3a02c98be447c87f577c17881f1f10e076d6af56bf748c59a44178"
  ]],
  ["yuva420p", 4, 3, [
    "09f937534f7130cde6718e96e4308dd6040b36c40396f649e6352148c8b6049c",
    "87adcd569407c2f4ba81feef03edac3eaf28470c4a56468786e0b3539a50d7b0"
  ]]
] as const) {
  const planes = [[8, 6], [chromaWidth, chromaHeight], [chromaWidth, chromaHeight], [8, 6]] as const;
  const frameSize = planes.reduce((size, [width, height]) => size + width * height, 0);
  const input = Buffer.from(Array.from({ length: frameSize * 4 }, (_, i) =>
    (71 * i + Math.floor(i / 3) + 17) % 256));

  it(`bundled ffmpeg preserves ${format} null samples`, async () => {
    assert.deepEqual(await run(input, format, "null"), input);
  });

  for (const [index, [columns, rows]] of ([[2, 2], [1, 4]] as const).entries()) {
    it(`bundled ffmpeg tiles every ${format} plane into ${columns}x${rows}`, async () => {
      const expected = Buffer.alloc(input.length);
      let planeOffset = 0;
      for (const [width, height] of planes) {
        for (let frame = 0; frame < 4; frame++) {
          for (let row = 0; row < height; row++) {
            const source = frame * frameSize + planeOffset + row * width;
            const target = planeOffset * 4 +
              (Math.floor(frame / columns) * height + row) * width * columns + frame % columns * width;
            input.copy(expected, target, source, source + width);
          }
        }
        planeOffset += width * height;
      }
      assert.equal(createHash("sha256").update(expected).digest("hex"), hashes[index]);
      assert.deepEqual(await run(input, format, `tile=layout=${columns}x${rows}`), expected);
    });
  }
}

async function run(input: Buffer, format: string, filter: string): Promise<Buffer> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-vsync", "0", "-pix_fmt", format, "-f", "rawvideo", "/out"],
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
