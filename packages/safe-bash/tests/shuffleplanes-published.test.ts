import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 negotiates all four mappings, including the implicit map3=3.
// Keep native samples outside limited YUV range to detect an RGB round trip.
const planes = [0, 1, 2, 3].map(plane => Buffer.from(
  Array.from({ length: 32 * 24 }, (_, sample) => (plane * 67 + sample * 17) % 256)
));
const opaque = Buffer.alloc(32 * 24, 255);

for (const [format, filter, expected] of [
  ["yuv444p", "shuffleplanes=0:2:1:3", [planes[0]!, planes[2]!, planes[1]!, opaque]],
  ["yuv444p", "shuffleplanes=0:2:1", [planes[0]!, planes[2]!, planes[1]!, opaque]],
  ["yuv444p", "shuffleplanes=0:1:2", [planes[0]!, planes[1]!, planes[2]!, opaque]],
  ["yuv444p", "shuffleplanes", [planes[0]!, planes[1]!, planes[2]!, opaque]],
  ["yuv444p", "shuffleplanes=map1=2:map2=1", [planes[0]!, planes[2]!, planes[1]!, opaque]],
  ["yuv444p", "shuffleplanes=0:2:1:0", [planes[0]!, planes[2]!, planes[1]!]],
  ["yuv444p", "shuffleplanes=3:2:1:0", [opaque, planes[2]!, planes[1]!, planes[0]!]],
  ["yuva444p", "shuffleplanes=0:2:1:3", [planes[0]!, planes[2]!, planes[1]!, planes[3]!]]
] as const) {
  it(`bundled ffmpeg negotiates ${format} ${filter} without losing native planes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.concat(planes.slice(0, format === "yuva444p" ? 4 : 3));
    try {
      await writeFuseFile(fs, "/in", input);
      let diagnostic = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "32x24", "-framerate", "25", "-i", "/in",
          "-vf", filter, "-vsync", "0", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(expected));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}

it("bundled shuffleplanes counts the added alpha plane against the output limit", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [];
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/in", Buffer.concat(planes.slice(0, 3)));
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: 3071 } }).execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "32x24", "-i", "/in", "-vf", "shuffleplanes=0:2:1",
        "-f", "rawvideo", "pipe:1"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("output limit exceeded"), diagnostic);
    assert.equal(Buffer.concat(stdout).length, 0);
  } finally {
    await fs.destroy();
  }
});
