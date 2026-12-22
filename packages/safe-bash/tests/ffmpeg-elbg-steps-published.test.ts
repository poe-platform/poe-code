import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-elbg-steps.json" with { type: "json" };

// Exact FFmpeg 7.0.2 framecrc recordings with four codewords and seed 42.
for (const { size, inputHex, expected } of fixtures) {
  for (const alias of ["n", "nb_steps"]) {
    for (const steps of [1, 6] as const) {
      test(`bundled ELBG ${size}x${size} respects ${alias}=${steps}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.from(inputHex, "hex");
        await writeFuseFile(fs, "/in", input);
        let stderr = "", reserved = 0, checks = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
            "-video_size", `${size}x${size}`, "-framerate", "3", "-i", "/in", "-vf",
            `elbg=codebook_length=4:seed=42:pal8=0:use_alpha=0:${alias}=${steps}`,
            "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "framecrc", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), expected[steps]);
        assert.notEqual(expected[1], expected[6]);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1);
        assert.equal(reserved, 0);
      });
    }
  }
}
