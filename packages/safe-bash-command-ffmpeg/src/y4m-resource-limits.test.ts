import assert from "node:assert/strict";
import { it } from "node:test";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const input = Buffer.from(
  "595556344d504547322057342048322046373a332049702041313a3120433432306a7065672058434f4c4f5252414e47453d4c494d495445440a" +
  "4652414d450a001040ebff5191d25aaaf0364652414d450a001040ebff5191d261a1e3414652414d450a001040ebff5191d26898d64c", "hex");
// Limited-range BT.601 integer products, with each signed product truncated
// before summing, match FFmpeg's x86 unscaled conversion.
const rgb = Buffer.from("9f0000b2000000628b88ffffffc8c9fd00001fc1ea6affff8b00009e0000005d799affffffd1d7e9060c31bcd87cffff760000890000005767acffffffd9e5d40e1a43b6c68effff", "hex");

for (const [limits, error] of [
  [{ maxFrames: 2 }, "maxFrames"],
  [{ maxPixelsPerFrame: 7 }, "maxPixelsPerFrame"],
  [{ maxMemoryBytes: 95 }, "maxMemoryBytes"],
  [{ maxInputBytes: 111 }, "EFBIG"],
  [{ maxOutputBytes: 71 }, "maxOutputBytes"],
  [{ maxFrames: 3 }, undefined],
  [{ maxPixelsPerFrame: 8 }, undefined],
  [{ maxMemoryBytes: 224 }, undefined],
  [{ maxInputBytes: 112 }, undefined],
  [{ maxOutputBytes: 72 }, undefined]
] as const) {
  it(`enforces Y4M ${JSON.stringify(limits)} through the public FFmpeg command`, async () => {
    // Keep the encoded-output boundary independent of showinfo diagnostics.
    const logLevel = "maxOutputBytes" in limits ? "error" : "info";
    const files = new Map<string, Uint8Array>([["/in", input]]);
    let stderr = "";
    let metrics: Parameters<NonNullable<FfmpegCommandsOptions["onMetrics"]>>[0] | undefined;
    const result = await executeWithFiles(createFfmpegCommand({ limits, onMetrics(value) { metrics = value; } }), {
      command: "ffmpeg", args: ["-v", logLevel, "-f", "yuv4mpegpipe", "-i", "/in", "-vf", "showinfo",
        "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    if (error) {
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes(error), stderr);
      assert.equal(files.has("/out"), false);
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(files.get("/out")!), rgb);
      assert.equal(metrics?.decodedFrames, 3);
      // Retain 112 input + 96 RGBA bytes; reading the input briefly holds two copies.
      assert.equal(metrics?.currentMemoryBytes, 208);
      assert.equal(metrics?.peakMemoryBytes, 224);
      if (logLevel === "info") for (const time of ["0", "0.428571", "0.857143"]) assert.ok(stderr.includes(`pts_time:${time}`), stderr);
    }
  });
}
