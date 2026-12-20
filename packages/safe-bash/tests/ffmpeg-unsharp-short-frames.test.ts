import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// The bundled runtime guarantees one unsharp worker even below the kernel's
// vertical overlap. These hashes come from an independent direct 2D binomial
// model: repeat borders, round blur once, apply float32-to-16.16 amount, clip.
// Both short frames and taller controls must contain the filtered samples.
for (const [height, options, hash] of [
  [9, "lx=9:ly=7:la=1.25", "af9d8a76178f6637b1953d82c425f820120767be59afaaccda79e3ba85a0317f"],
  [9, "lx=7:ly=9:la=-1.25", "bdc7f3bed34980de3e686e04ffa4ff05cfec8eb3d11f05d6d3ddafc98d965972"],
  [9, "lx=3:ly=7:la=0.00002", "d747642d6ccde64e8aa9da5769f0260e55bbef9d4830b66e0544b3b8d56abdc6"],
  [17, "lx=9:ly=7:la=1.25", "e011a3d53307555f631517983cb9d30a08280463ae9e31ac33f0cb0306455533"],
  [17, "lx=7:ly=9:la=-1.25", "9a471b434506726348043eb173f1e7aaa573e1abfdcba008c38305a5ae402715"],
  [17, "lx=3:ly=7:la=0.00002", "4ec8daba53cbe25d9ca8fdf7eec32ecdc10b8c7a5aa5516083d0813ccdfbff61"]
] as const) {
  test(`bundled unsharp=${options} filters two 11x${height} frames`, async () => {
    const input = Buffer.from(Array.from({ length: 11 * height * 2 }, (_, i) => {
      const x = i % 11, y = Math.floor(i / 11) % height, t = Math.floor(i / (11 * height));
      return (23 * x + 41 * y + 67 * t + (x === 0 || x === 10 || y === 0 || y === height - 1 ? 90 : 0)) % 256;
    }));
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `11x${height}`,
          "-framerate", "7/3", "-i", "/in", "-vf", `unsharp=${options},showinfo`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      const frames = stderr.split("\n").filter(line => line.includes("showinfo") && line.includes(" n:"));
      assert.equal(frames.length, 2, stderr);
      assert.ok(frames[0]!.includes("pts:      0"), frames[0]);
      assert.ok(frames[1]!.includes("pts:      1"), frames[1]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
