import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: planes=0 preserves every main-stream byte.
for (const [width, height, count, hash] of [
  [64, 32, 4, "0ff4c88006176c63fee3ef241f49e7fa74dfd4bbaa7a0b61087df84773bec8b5"],
  [128, 64, 4, "23ec559a060d6f0f13635799d9e1805164891f0cd77ac500edda928a032216c2"],
  [128, 64, 12, "e4dd5bae308b2fecfc0b4007e8313431730972185a058b28281bb83f874f5f93"]
] as const) {
  for (const filter of ["xcorrelate=planes=0", "null"]) {
    it(`${filter} preserves recorded ${width}x${height}/${count} grayscale frames and timing`, async t => {
      const main = Buffer.from(Array.from({ length: width * height * count }, (_, i) =>
        (13 * (i % width) + 29 * (Math.floor(i / width) % height) + 37 * Math.floor(i / (width * height))) % 256));
      const reference = Buffer.from(Array.from({ length: 9 * count }, (_, i) =>
        (61 * (i % 3) + 17 * (Math.floor(i / 3) % 3) + 43 * Math.floor(i / 9)) % 256));
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/in2", reference);
      let reserved = 0, reservations = 0, checks = 0;
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`,
          "-framerate", "4", "-i", "/in", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "3x3",
          "-framerate", "4", "-i", "/in2", "-filter_complex",
          `${filter === "null" ? "[0:v]" : "[0:v][1:v]"}${filter},showinfo[out]`, "-map", "[out]",
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reservations++; reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const bytes = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(bytes, main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
      assert.ok(reservations > 0);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), hash);
      const lines = stderr.split("\n").filter(line => line.includes("pts_time:"));
      assert.equal(lines.length, count, stderr);
      for (const [index, line] of lines.entries()) {
        assert.equal(Number(line.split("pts_time:")[1]!.trim().split(" ")[0]), index / 4);
      }
    });
  }
}
