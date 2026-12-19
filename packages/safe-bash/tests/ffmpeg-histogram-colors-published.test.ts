import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame outputs recorded with FFmpeg 5.1.4 WebAssembly.
const inputs = {
  "gbrp": "2b4a6988a7c6e52b4a6988a7c6e52b4a567594b3d2f110567594b3d2f1105675001f3e5d7c9bba001f3e5d7c9bba001f486786a5c4e302486786a5c4e30248677392b1d0ef0e2d7392b1d0ef0e2d73921d3c5b7a99b8d71d3c5b7a99b8d71d3c",
  "gbrap": "2b4a6988a7c6e52b4a6988a7c6e52b4a567594b3d2f110567594b3d2f1105675001f3e5d7c9bba001f3e5d7c9bba001f81a0bfdefd1c3b81a0bfdefd1c3b81a0486786a5c4e302486786a5c4e30248677392b1d0ef0e2d7392b1d0ef0e2d73921d3c5b7a99b8d71d3c5b7a99b8d71d3c9ebddcfb1a39589ebddcfb1a39589ebd"
} as const;

const cases = [
  ["gbrp", "colors_mode=blackonwhite", "l=blackonwhite", "64264773ba75dcde0079140f1ccd2542361d0b73ecff01aaaa5d6e6bd3293bf8"],
  ["gbrp", "l=coloronblack", "colors_mode=coloronblack", "600d91486a677252bb943b61e7589bb2ff1e8ab80517d49e5b7e1f2aa861de73"],
  ["gbrp", "fgopacity=0.2", "f=0.2", "f25403ad4b47880246477d7657d37ff05484bfd01b06244e5efd961030933999"],
  ["gbrp", "bgopacity=0.1", "b=0.1", "f25403ad4b47880246477d7657d37ff05484bfd01b06244e5efd961030933999"],
  ["gbrap", "fgopacity=0.2", "f=0.2", "96c84c30c3a5dcda5a36a45842dbd672f03f5e19bff2141cf1e7b496ff08d134"],
  ["gbrap", "bgopacity=0.1", "b=0.1", "c7982125ba95253c3752df995911c09d4c7803cac02c8fdb9bd291b61d34a4e9"],
  ["gbrap", "f=1:b=0", "fgopacity=1:bgopacity=0", "8f8ea74ccd29901ed37db0cc807b0a5d116633d04289db2dc06b64b2a7f60a2a"],
] as const;

for (const [format, option, alias, expectedHash] of cases) {
  test(`bundled histogram ${format} ${option} and its alias match native pixels`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createFfmpegCommand();
    try {
      await writeFuseFile(fs, "/in", Buffer.from(inputs[format], "hex"));
      for (const setting of [option, alias]) {
        const errors: Uint8Array[] = [];
        const result = await command.execute({ command: "ffmpeg", fs, cwd: "/", env: {},
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "4", "-i", "/in", "-vf", `histogram=${setting}`,
            "-fps_mode", "passthrough", "-pix_fmt", format === "gbrap" ? "rgba" : "rgb24",
            "-f", "rawvideo", "/out"],
          stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
          stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, 2 * 256 * 636 * (format === "gbrap" ? 4 : 3));
        assert.equal(createHash("sha256").update(output).digest("hex"), expectedHash, setting);
        if (format === "gbrap") {
          assert.equal(output[3], option === "fgopacity=0.2" ? 51 : option === "f=1:b=0" ? 255 : 178);
          assert.equal(output[7], option === "bgopacity=0.1" ? 25 : option === "f=1:b=0" ? 0 : 127);
          for (const row of [200, 412, 624]) {
            assert.equal(output[row * 256 * 4 + 3], 0, "RGB scale alpha remains zero");
          }
        }
      }
    } finally { await fs.destroy(); }
  });
}
