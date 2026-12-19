import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Two authored 8x2 frames. Subsampling factors follow FFmpeg's pixel descriptors.
for (const [format, hsub, vsub, depth, alpha] of [
  ["yuv420p", 2, 2, 8, false],
  ["yuv420p10le", 2, 2, 10, false],
  ["yuv420p16le", 2, 2, 16, false],
  ["yuva420p", 2, 2, 8, true],
  ["yuv422p", 2, 1, 8, false],
  ["yuv444p", 1, 1, 8, false],
  ["yuv444p10le", 1, 1, 10, false],
  ["yuv444p16le", 1, 1, 16, false],
  ["yuva444p", 1, 1, 8, true]
] as const) {
  const samples = 16 * (alpha ? 2 : 1) + 32 / hsub / vsub;
  const frameBytes = samples * (depth > 8 ? 2 : 1);
  const input = Buffer.alloc(frameBytes * 2);
  for (let i = 0; i < samples * 2; i++) {
    const value = (i * 13 + 21) % 2 ** depth;
    if (depth > 8) input.writeUInt16LE(value, i * 2);
    else input[i] = value;
  }
  const hashes = [0, 1].map(i => createHash("sha256")
    .update(input.subarray(i * frameBytes, (i + 1) * frameBytes)).digest("hex"));
  const expressions: [string, number, number][] = [["hsub", hsub, 1], ["vsub", vsub, 1]];
  if (format === "yuv420p10le" || format === "yuv422p") {
    expressions.push(["2", 2, 1], ["w", 8, 1], ["h", 2, 1], ["a", 4, 1],
      ["sar", 2, 3], ["dar", 8, 3]);
  }
  for (const filter of ["setsar", "setdar"]) {
    for (const [expression, numerator, denominator] of expressions) {
      it(`${filter}=${expression} retains ${format} samples and sets the exact aspect`, async () => {
        const volume = Volume.fromJSON({ "/in": input });
        let stdout = "", stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x2",
            "-framerate", "4", "-i", "/in", "-vf", `setsar=2/3,${filter}=${expression}`,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "framehash", "-"],
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        let n = numerator, d = denominator * (filter === "setdar" ? 4 : 1);
        let divisor = n, rest = d;
        while (rest) [divisor, rest] = [rest, divisor % rest];
        n /= divisor; d /= divisor;
        const lines = stdout.trim().split("\n");
        assert.equal(lines.find(line => line.startsWith("#sar ")), `#sar 0: ${n}/${d}`);
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(part => part.trim())),
          hashes.map((hash, i) => ["0", String(i), String(i), "1", String(frameBytes), hash]));
      });
    }
  }
}
