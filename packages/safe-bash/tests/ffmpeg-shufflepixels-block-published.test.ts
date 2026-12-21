import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-shufflepixels-block.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, independently checked against the seeded block map.
// Standalone directions must match: an identity filter also passes a roundtrip.
for (const sample of reference.cases) {
  for (const filter of sample.filters) {
    for (const format of ["rawvideo", "framecrc"]) {
      test(`bundled ${filter} matches recorded ${format} across four frames`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.from(reference.inputHex, "hex");
        await writeFuseFile(fs, "/in", input);
        let stderr = "", reserved = 0, checks = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
            "-video_size", "8x12", "-framerate", "4", "-i", "/in", "-vf", filter,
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
          assert.notEqual(sample.expectedHex, reference.inputHex);
          assert.equal(output.toString("hex"), sample.expectedHex);
        } else {
          const packets = output.toString().split("\n").filter(line => line.trim() && !line.startsWith("#"));
          assert.deepEqual(packets.map(line => line.split(",").map(Number)), sample.packets);
          assert.ok(output.toString().includes("#tb 0: 1/4\n"));
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 0);
        assert.equal(reserved, 0);
      });
    }
  }
}
