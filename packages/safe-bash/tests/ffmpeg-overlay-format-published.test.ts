import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Alternating saturated red/blue pixels must share chroma in 420 and 422.
// FFmpeg 5.1.4 Wasm recordings; RGB remains an exact identity control.
for (const [format, pair] of [
  ["yuv420", "941694ff660066ff"],
  ["yuv422", "941694fe660066fe"],
  ["rgb", "ff0000ff0000ffff"]
] as const) {
  for (const coverage of ["transparent", "offscreen", "opaque GBRAP"] as const) {
    it(`bundled overlay selects ${format} before compositing ${coverage} input`, async () => {
      const stripes = Buffer.from("ff0000ff0000ffff".repeat(128), "hex");
      const main = Buffer.concat(Array.from({ length: 4 }, () => stripes));
      const planar = coverage === "opaque GBRAP";
      const overlay = planar
        ? Buffer.concat([Buffer.alloc(256), Buffer.from("00ff".repeat(128), "hex"),
          Buffer.from("ff00".repeat(128), "hex"), Buffer.alloc(256, 255)])
        : Buffer.from((coverage === "transparent" ? "00000000" : "000000ff").repeat(8), "hex");
      const fs = createMemoryFuseFileSystem();
      let stderr = "";
      const stdout: Uint8Array[] = [];
      try {
        await writeFuseFile(fs, "/in", main);
        await writeFuseFile(fs, "/overlay", overlay);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-y",
            "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "16x16", "-framerate", "4", "-i", "/in",
            "-f", "rawvideo", "-pixel_format", planar ? "gbrap" : "rgba",
            "-video_size", planar ? "16x16" : "4x2", "-framerate", "4", "-i", "/overlay",
            "-filter_complex", `[0:v][1:v]overlay=format=${format}:x=${coverage === "offscreen" ? 16 : 0},split[pixels][timing]`,
            "-map", "[pixels]", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "rawvideo", "/out",
            "-map", "[timing]", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "framehash", "pipe:1"],
          stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.equal(output.subarray(0, 8).toString("hex"), pair);
        assert.deepEqual(output, Buffer.from(pair.repeat(128 * 4), "hex"));
        const timing = Buffer.concat(stdout).toString().trim().split("\n");
        assert.ok(timing.includes("#tb 0: 1/4"));
        assert.deepEqual(timing.filter(line => !line.startsWith("#")).map(line =>
          line.split(",").slice(0, 5).map(value => Number(value.trim()))),
        [0, 1, 2, 3].map(index => [0, index, index, 1, 1024]));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/overlay")), overlay);
      } finally { await fs.destroy(); }
    });
  }
}
