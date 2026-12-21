import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings, independently checked against the seeded column map.
for (const [direction, columns, checksums] of [
  ["forward", [4, 5, 6, 7, 2, 3, 0, 1], [2999987744, 4282396672, 297742304, 120532928]],
  ["inverse", [6, 7, 4, 5, 0, 1, 2, 3], [2865770016, 4181733376, 230633440, 154087360]]
] as const) {
  for (const format of ["rawvideo", "framecrc"]) {
    test(`bundled shufflepixels horizontal ${direction} matches recorded ${format}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(Array.from({ length: 8 * 12 * 4 }, (_, i) =>
        (37 * (i % 8) + 57 * (Math.floor(i / 8) % 12) + 29 * Math.floor(i / 96)) % 256));
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "8x12", "-framerate", "4", "-i", "/in", "-vf",
          `shufflepixels=mode=horizontal:direction=${direction}:width=2:height=2:seed=42`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", format, "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout for file output"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if (format === "rawvideo") {
        const expected = Buffer.from(input.map((_, i) => input[i - i % 8 + columns[i % 8]!]!));
        assert.notDeepEqual(expected, input);
        assert.deepEqual(output, expected);
      } else {
        const packets = output.toString().split("\n").filter(line => line.trim() && !line.startsWith("#"));
        assert.deepEqual(packets.map(line => line.split(",").map(Number)),
          checksums.map((checksum, frame) => [0, frame, frame, 1, 96, checksum]));
        assert.ok(output.toString().includes("#tb 0: 1/4\n"));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 0);
      assert.equal(reserved, 0);
    });
  }
}
