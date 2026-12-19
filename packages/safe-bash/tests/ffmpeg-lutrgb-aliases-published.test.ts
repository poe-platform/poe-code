import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// First-frame SHA256 values recorded with @ffmpeg/core 0.12.10.
for (const [format, alias, component, hash] of [
  ["gbrap", "u", 1, "0e31539daa3f8464e5733f1033e11671e7b714c23c76d7c32fa9c09d5ba2262a"],
  ["gbrap", "v", 2, "57c20a5f1ea351822a8797b9e41585cb2e0f808ceefbfcb7f14bfc875a5a754f"],
  ["gbrap", "y", 0, "68a3530ec6a0ca23415ceec7c7b86375436f92bb1b5b6338033f15542f16a570"],
  ["rgba", "u", 1, "1c9636ea13c2c763bb9b3e51b14312604d5b788ef4a9eb9bf156e269c13f7292"],
  ["rgba", "v", 2, "d2f128c55cc47ae9d6956fb4c705f1780e63acc67388fcd3c4dd9698e6007ab5"],
  ["rgba", "y", 0, "eec73ad0f9a6403ab94fb77f8ceecd4d08adea8032f3029af8672e4e95097a19"]
] as const) {
  test(`bundled ${format} lutrgb ${alias} matches c${component} across three frames`, async () => {
    const input = Buffer.from(Array.from({ length: 768 * 3 }, (_, i) =>
      (37 * i + Math.floor(i / 9) + 47 * Math.floor(i / 192)) % 256));
    // GBRAP stores green, blue, red, alpha planes; RGBA interleaves components.
    const expected = input.map((value, i) => {
      const channel = format === "rgba" ? i % 4 : [1, 2, 0, 3][Math.floor(i % 768 / 192)];
      return channel === component ? 255 - value : value;
    });
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      for (const option of [alias, `c${component}`]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", `lutrgb=${option}=negval`,
            "-vsync", "0", "-pix_fmt", format, "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.equal(createHash("sha256").update(output.subarray(0, 768)).digest("hex"), hash);
        assert.deepEqual(output, expected);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
