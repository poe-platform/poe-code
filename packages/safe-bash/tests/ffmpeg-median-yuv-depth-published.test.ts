import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded from the FFmpeg n7.0.2 median reference: replicated-edge neighborhoods,
// float32 percentile rank, and a shared radius clipped by the selected planes.
// Three distinct frames retain low bits in every 10/16-bit YUV plane.
for (const [layout, depth, width, height, mask, options, expected] of [
  [420, 10, 5, 3, 15, "radius=1:radiusV=0:planes=15:percentile=0.5",
    "b12ad7ba4c7499e84d86dc2089a2ef6acc305ad22bcf13ed4a584effc44b46ba"],
  [420, 10, 7, 5, 2, "radius=2:radiusV=1:planes=2:percentile=0",
    "245227ffb20846088f5c24cc12cace104dcac8781eb5f0666e35313b63120f83"],
  [420, 10, 7, 5, 1, "radius=2:radiusV=0:planes=1:percentile=1",
    "01b7cc1a2acede2a2541b12d87d1f82e88d214c2fd8d1d960df385b11c0ba70f"],
  [420, 16, 5, 3, 15, "radius=1:radiusV=0:planes=15:percentile=0.5",
    "b1d4df807963ef1bc0f020d20640d1780244b6763cd2b73e23d72295fcc7ddef"],
  [420, 16, 7, 5, 2, "radius=2:radiusV=1:planes=2:percentile=0",
    "53198075208b4ac9ebfe0355d02d8056d36281089dd5295d1f1081554f150d8f"],
  [420, 16, 7, 5, 1, "radius=2:radiusV=0:planes=1:percentile=1",
    "85403c1ed08d0fd48329b8513ed4825be05336e09132b36debb42e907f92d4aa"],
  [444, 10, 5, 3, 15, "radius=1:radiusV=0:planes=15:percentile=0.5",
    "a118710624eb01827b3cbc50d5188acd49f9457ed987bee875161458466fb2e4"],
  [444, 10, 7, 5, 2, "radius=2:radiusV=1:planes=2:percentile=0",
    "920ce2af926c0640f8c11204e255f8cc6f9ced1c4992da9e9d1f727cc674d381"],
  [444, 10, 7, 5, 1, "radius=2:radiusV=0:planes=1:percentile=1",
    "2f6a745ec0b4eaefbd1bdbd079690bad38e5a8a838968dbde215258421ddc46e"],
  [444, 16, 5, 3, 15, "radius=1:radiusV=0:planes=15:percentile=0.5",
    "81fa26b4084cf48b17fdc3036d479b04fbe4f91dc2d70f04dad69cad69701e6c"],
  [444, 16, 7, 5, 2, "radius=2:radiusV=1:planes=2:percentile=0",
    "7199dc67ac6658df6515919c06fc7edbd0aca24dcc98ddb57d8ca3224a990c0d"],
  [444, 16, 7, 5, 1, "radius=2:radiusV=0:planes=1:percentile=1",
    "5aa61be016da7b4cd59029a6bc341aa8d379aa788053ec51c1edd03c4a4691b5"]
] as const) {
  test(`bundled median retains YUV${layout} ${depth}-bit samples (${width}x${height}, ${options})`, async () => {
    const format = `yuv${layout}p${depth}le`;
    const chromaSize = layout === 420 ? Math.ceil(width / 2) * Math.ceil(height / 2) : width * height;
    const sizes = [width * height, chromaSize, chromaSize];
    const input = Buffer.concat(Array.from({ length: 3 }, (_, frame) => sizes.map((size, plane) => {
      const bytes = Buffer.alloc(size * 2);
      for (let i = 0; i < size; i++) {
        const value = ((i * 73 + plane * 47 + frame * 91) * (depth === 16 ? 127 : 3) + 7) % (2 ** depth);
        bytes.writeUInt16LE(value, i * 2);
      }
      return bytes;
    })).flat());
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      for (const filter of mask === 15 ? ["null", `median=${options}`] : [`median=${options}`]) {
        const errors: Uint8Array[] = [];
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg",
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.equal(output.length, input.length);
        if (filter === "null") {
          assert.deepEqual(output, input);
        } else {
          assert.equal(createHash("sha256").update(output).digest("hex"), expected);
          let offset = 0;
          for (let frame = 0; frame < 3; frame++) {
            for (const [plane, size] of sizes.entries()) {
              const end = offset + size * 2;
              if (!(mask & (1 << plane))) {
                assert.deepEqual(output.subarray(offset, end), input.subarray(offset, end));
              }
              offset = end;
            }
          }
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
