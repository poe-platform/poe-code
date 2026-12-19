import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";
import fixtures from "./fixtures/bitplanenoise-depth.json" with { type: "json" };

// Exact raw samples recorded with FFmpeg 5.1.4 WASM; no RGB conversion or tolerance.
for (const { format, inputHex, outputs } of fixtures) {
  for (const [bitplane, render, graph] of [
    ["1", true, false], ["3", true, false], ["8", true, false],
    ["8", false, true], ["8", true, true]
  ] as const) {
    it(`bitplanenoise ${format} plane ${bitplane}, render=${render}, graph=${graph}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", Buffer.from(inputHex, "hex"));
        const errors: Uint8Array[] = [];
        const filter = `bitplanenoise=bitplane=${bitplane}:filter=${render ? "true" : "0"}`;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: new AbortController().signal,
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "1", "-i", "/in",
            ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
            "-pix_fmt", format, "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
          Buffer.from(render ? outputs[bitplane] : inputHex, "hex"));
      } finally { await fs.destroy(); }
    });
  }
}
