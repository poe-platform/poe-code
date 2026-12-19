import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Two-frame inputs and complete outputs recorded with FFmpeg 5.1.4 WebAssembly.
const inputs = {
  gbrp: "2b4a6988a7c6e52b4a6988a7c6e52b4a567594b3d2f110567594b3d2f1105675001f3e5d7c9bba001f3e5d7c9bba001f486786a5c4e302486786a5c4e30248677392b1d0ef0e2d7392b1d0ef0e2d73921d3c5b7a99b8d71d3c5b7a99b8d71d3c",
  gbrap: "2b4a6988a7c6e52b4a6988a7c6e52b4a567594b3d2f110567594b3d2f1105675001f3e5d7c9bba001f3e5d7c9bba001f81a0bfdefd1c3b81a0bfdefd1c3b81a0486786a5c4e302486786a5c4e30248677392b1d0ef0e2d7392b1d0ef0e2d73921d3c5b7a99b8d71d3c5b7a99b8d71d3c9ebddcfb1a39589ebddcfb1a39589ebd"
} as const;

for (const [format, mask, outputFormat, height, hash] of [
  ["gbrp", 1, "rgb24", 212, "080c64b2c2b16efa07f7e5972de0af2672f636277452780a9fe72f6f2b8af391"],
  ["gbrp", 5, "rgb24", 424, "6237e452093ee82e0360ece3a1c03b061557828bc2fe4014b7e7ef932b07f489"],
  ["gbrap", 8, "rgba", 212, "59a8c5631dbb5f36447d400c3f4251867b83df33e35979cca77f942794fe498e"],
  ["gbrp", 7, "rgb24", 636, "f25403ad4b47880246477d7657d37ff05484bfd01b06244e5efd961030933999"],
  ["gbrap", 7, "rgba", 636, "cf6f2a7d754ed7aee129aa14b8ebf49e19a03a5f1df44092da6b453a953e889f"]
] as const) {
  for (const option of ["components", "c"]) {
    test(`bundled ${format} histogram ${option}=${mask} matches native panels and pixels`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(inputs[format], "hex");
      let stderr = "";
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "4", "-i", "/in", "-vf", `histogram=${option}=${mask}`,
            "-fps_mode", "passthrough", "-pix_fmt", outputFormat, "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, 2 * 256 * height * (outputFormat === "rgba" ? 4 : 3));
        assert.equal(createHash("sha256").update(output).digest("hex"), hash);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally { await fs.destroy(); }
    });
  }
}
