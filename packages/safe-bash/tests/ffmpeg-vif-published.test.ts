import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: identical gray textures (13*x+29*y+37*t)%256 at 4 fps.
for (const [width, height, count, hash] of [
  [64, 32, 4, "0ff4c88006176c63fee3ef241f49e7fa74dfd4bbaa7a0b61087df84773bec8b5"],
  [128, 64, 4, "23ec559a060d6f0f13635799d9e1805164891f0cd77ac500edda928a032216c2"],
  [128, 64, 12, "e4dd5bae308b2fecfc0b4007e8313431730972185a058b28281bb83f874f5f93"]
] as const) {
  for (const filter of ["vif", "null"]) {
    test(`bundled ffmpeg ${filter} matches recorded ${width}x${height}/${count} frames and scores`, async t => {
      const input = Buffer.from(Array.from({ length: width * height * count }, (_, i) =>
        (13 * (i % width) + 29 * (Math.floor(i / width) % height) + 37 * Math.floor(i / (width * height))) % 256));
      assert.equal(createHash("sha256").update(input).digest("hex"), hash);
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", input);
      const raw = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`, "-framerate", "4"];
      let stderr = "";
      let reserved = 0, reservations = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", ...raw, "-i", "/in",
          ...(filter === "null" ? ["-vf", "null"] : [...raw, "-i", "/in2",
            "-filter_complex", "[0:v][1:v]vif[out]", "-map", "[out]"]),
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reservations++; reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), input);
      const scores = stderr.split("\n").filter(line => line.includes("VIF scale="));
      assert.deepEqual(scores.map(line => line.slice(line.indexOf("VIF scale="))), filter === "null" ? [] :
        [0, 1, 2, 3].map(scale => `VIF scale=${scale} average:1.000000 min:1.000000: max:1.000000`));
      assert.ok(reservations > 0);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}
