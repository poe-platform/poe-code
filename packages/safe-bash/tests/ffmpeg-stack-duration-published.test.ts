import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 results: three 2 fps frames stacked with four 4 fps
// frames. An unspecified stack duration becomes one muxer tick, including the
// last frame, even though the longer input ends two ticks after its last PTS.
for (const [stack, labels, checksums] of [
  ["hstack", "[0:v][1:v]", ["0x067801c4", "0x07900214", "0x0a6002b4", "0x0b780304", "0x0d300354"]],
  ["hstack", "[1:v][0:v]", ["0x094801c4", "0x0b000214", "0x0dd002b4", "0x0f880304", "0x10a00354"]],
  ["vstack", "[0:v][1:v]", ["0x051801c4", "0x05e00214", "0x08b002b4", "0x09780304", "0x0b800354"]],
  ["vstack", "[1:v][0:v]", ["0x0ab801c4", "0x0cc00214", "0x0f9002b4", "0x11980304", "0x12600354"]]
] as const) {
  it(`bundled ${stack} preserves unspecified duration with ${labels}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", Buffer.from("0a0b0c0d1e1f202132333435", "hex"));
      await writeFuseFile(fs, "/in2", Buffer.from("6465666778797a7b8c8d8e8fa0a1a2a3", "hex"));
      for (const [shortest, cap, count] of [[0, 0, 5], [1, 0, 4], [0, 2, 2]]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-y",
            "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2", "-framerate", "2", "-i", "/in",
            "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2", "-framerate", "4", "-i", "/in2",
            "-filter_complex", `${labels}${stack}=inputs=2:shortest=${shortest}[out]`, "-map", "[out]",
            "-enc_time_base", "1:4", "-fps_mode", "passthrough", "-pix_fmt", "gray",
            ...(cap ? ["-frames:v", String(cap)] : []), "-f", "framecrc", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
        assert.ok(output.split("\n").includes("#tb 0: 1/4"), output);
        assert.ok(output.split("\n").includes(`#dimensions 0: ${stack === "hstack" ? "4x2" : "2x4"}`), output);
        assert.deepEqual(output.trim().split("\n").filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim())),
        checksums.slice(0, count).map((checksum, i) => ["0", String(i), String(i), "1", "8", checksum]),
        `shortest=${shortest}, cap=${cap}`);
      }
    } finally { await fs.destroy(); }
  });
}
