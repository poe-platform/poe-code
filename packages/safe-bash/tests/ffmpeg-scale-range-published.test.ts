import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Uint8Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216);
// FFmpeg 8.0.1 libswscale range coefficients, checked against the published runtime.
// Luma matches the recorded 5.1.4 control; newer chroma rounding differs by at most one.
const limited = Uint8Array.from(Buffer.from(
  "1e3e5d7d9dbd23436282a2c228486887a7c72d4d6d8daccc32527292b1d138577797b7d63d5c7c9cbc22426281a1c127486989aaca2d4d6e8eafd032537394b4d538587999bada3d",
  "hex"
));

const full = Uint8Array.from(Buffer.from(
  "002b5681acd707325d88b3de0e39648fbae515406b96c1ec1c47729dc8f3234e79a4cffa2a5580abd606315c87b2dd0d37618bb5df133d6892bce61a446e99c3ed214b759fc9f428",
  "hex"
));

for (const [filter, expected] of [
  ["scale=in_range=tv", input],
  ["scale=out_range=tv", input],
  ["scale=in_range=tv:out_range=tv", input],
  ["scale=in_range=pc:out_range=tv", limited],
  ["scale=in_range=tv:out_range=pc", full],
  ["scale=in_range=jpeg:out_range=mpeg", limited]
] as const) {
  test(`bundled ffmpeg applies ${filter} to native YUV420 samples`, async () => {
    await scale("-vf", filter, expected);
  });
}

test("bundled complex scale converts full to limited YUV420 range", async () => {
  await scale("-filter_complex", "[0:v]scale=in_range=pc:out_range=tv", limited);
});

async function scale(entrypoint: string, filter: string, expected: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
        "-video_size", "8x6", "-i", "/in", entrypoint, filter,
        "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, stdin: toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: AbortSignal.timeout(10000),
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/out"), expected);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.ok(peak > 0, "conversion reserves caller memory");
    assert.equal(reserved, 0, "conversion releases caller memory");
  } finally { await fs.destroy(); }
}
