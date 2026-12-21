import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Exact FFmpeg 7.0.2 recordings, three frames at 3 fps. Without alpha, the
// smaller inputs converge to one centroid; 32x24 converges to two. Alpha
// participates in both assignment and centroid averaging when enabled.
for (const [width, height] of [[8, 8], [16, 16], [32, 24]] as const) {
  for (const alpha of [false, true]) {
    for (const aliases of [false, true]) {
      test(`elbg two codewords ${width}x${height}, alpha=${alpha}, aliases=${aliases}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.alloc(width * height * 3 * 4);
        const expected = Buffer.alloc(input.length);
        const colors = [[0, 64, 0, 0], [2, 64, 2, 64], [252, 64, 252, 192], [254, 64, 254, 254]];
        for (let frame = 0; frame < 3; frame++) {
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const color = (x + y + frame) % 4;
              const offset = ((frame * height + y) * width + x) * 4;
              input.set(colors[color]!, offset);
              expected.set(!alpha && width < 32 ? [127, 64, 127, 255] : color < 2 ?
                [1, 64, 1, alpha ? 32 : 255] : [253, 64, 253, alpha ? 223 : 255], offset);
            }
          }
        }
        await writeFuseFile(fs, "/in", input);
        const options = aliases ? "l=2:n=10:s=42" : "codebook_length=2:nb_steps=10:seed=42";
        // Exercise both the default opaque alpha and explicit use_alpha=0.
        const filter = `elbg=${options}${alpha ? ":use_alpha=1" : aliases ? ":use_alpha=0" : ""}`;
        let stderr = "";
        let reserved = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-filter_threads", "1", "-threads", "1",
            "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`,
            "-framerate", "3", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
            "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.equal(reserved, 0);
      });
    }
  }
}
