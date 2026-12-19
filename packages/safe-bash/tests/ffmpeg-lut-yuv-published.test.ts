import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// Four planar YUV444 frames at 4 fps; complete output hashes recorded with FFmpeg 5.1.4 WASM.
for (const [width, hash] of [
  [8, "c1b158979d6e69f59039234205e596edfb8086e71b46b4bfe98f999906e72059"],
  [12, "4d2d72f2857807ee23a284b852403167c94c57d604cf15c14007401384632036"]
] as const) {
  const planeSize = width * 8;
  const input = Buffer.from(Array.from({ length: planeSize * 3 * 4 }, (_, i) =>
    (17 * (i % width) + 33 * Math.floor(i % planeSize / width) +
      61 * (Math.floor(i / planeSize) % 3) + 7 * Math.floor(i / (planeSize * 3))) % 256));

  for (const alias of ["y", "c0"]) {
    test(`bundled lut=${alias}=negval preserves native YUV444 ranges at ${width}x8`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
        const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format yuv444p -video_size ${width}x8 -framerate 4 -i /in -vf lut=${alias}=negval -fps_mode passthrough -pix_fmt yuv444p -f rawvideo /out`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.equal(output.length, input.length);
        assert.equal(createHash("sha256").update(output).digest("hex"), hash);
        // Unselected chroma uses clipval: preserve legal samples, clip only outside 16..240.
        for (let frame = 0; frame < 4; frame++) {
          const start = (frame * 3 + 1) * planeSize;
          assert.deepEqual(output.subarray(start, start + 2 * planeSize),
            input.subarray(start, start + 2 * planeSize).map(value => Math.max(16, Math.min(240, value))));
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }

  if (width === 8) {
    test("bundled lut SDK preserves four frame timestamps and durations at 4 fps", async () => {
      const fs = createMemoryFuseFileSystem();
      let stderr = "";
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
            "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf", "lut=c0=negval",
            "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "framehash", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const lines = Buffer.from(await readFuseFile(fs, "/out")).toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/4"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim())), [
          ["0", "0", "0", "1", "192", "61169b0001333b65388467d49d0fa8be64d57256a2934ca206e71e0fddb4c881"],
          ["0", "1", "1", "1", "192", "c1e216383b5fb96be6634a035b833a3c40a0f341bd3a4aaaae394d363a4db192"],
          ["0", "2", "2", "1", "192", "e5e3ea2a77b867649c26aa6c86bc430a2fb18b4d99b2192c78ae91fd4dbb6404"],
          ["0", "3", "3", "1", "192", "55d037e0fcf7a11176a7798fb0dc4c55d7ffb5f6ae585bcbc1822f7eae2ed021"]
        ]);
      } finally {
        await fs.destroy();
      }
    });
  }
}
