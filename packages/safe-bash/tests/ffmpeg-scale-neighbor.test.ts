import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from("00254a6f94b9de03284d7297bce1062b355a7fa4c9ee13385d82a7ccf1163b60", "hex");

// Recorded FFmpeg 5.1.4 outputs, independently qualified against n7.0.2
// libswscale/utils.c's rounded 16.16 point coordinates. Two 4x4 gray frames.
const cases = [
  {
    width: 8, height: 6,
    expected: Buffer.from("000025254a4a6f6f9494b9b9dede03039494b9b9dede030328284d4d72729797bcbce1e106062b2bbcbce1e106062b2b35355a5a7f7fa4a4c9c9eeee13133838c9c9eeee131338385d5d8282a7a7ccccf1f116163b3b6060f1f116163b3b6060", "hex")
  },
  {
    width: 3, height: 5,
    expected: Buffer.from("00256f94b903284d97284d97bce12b355aa4c9ee385d82cc5d82ccf11660", "hex")
  },
  // Source-qualified coordinates cover the transposed axes, reduction on both
  // axes, and exact 2x enlargement. In particular, 4 -> 3 selects [0, 1, 3].
  ...[
    { columns: [0, 1, 2, 2, 3], rows: [0, 1, 3] },
    { columns: [0, 1, 3], rows: [0, 1, 3] },
    { columns: [0, 0, 1, 1, 2, 2, 3, 3], rows: [0, 0, 1, 1, 2, 2, 3, 3] }
  ].map(({ columns, rows }) => ({
    width: columns.length, height: rows.length,
    expected: Buffer.from([0, 1].flatMap(frame => rows.flatMap(y =>
      columns.map(x => input[frame * 16 + y * 4 + x]!))))
  }))
];

for (const { width, height, expected } of cases) {
  it(`bundled ffmpeg uses native neighbor coordinates for 4x4 -> ${width}x${height}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "4x4", "-framerate", "4", "-i", "/in.raw",
          "-vf", `scale=${width}:${height}:flags=neighbor`, "-fps_mode", "passthrough",
          "-pix_fmt", "gray", "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    } finally {
      await fs.destroy();
    }
  });
}
