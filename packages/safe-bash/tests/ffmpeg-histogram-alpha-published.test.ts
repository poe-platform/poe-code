import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Two 4x4 GBRAP frames at 4 fps; complete RGBA output recorded with FFmpeg 5.1.4 WebAssembly.
const input = Buffer.from("2b4a6988a7c6e52b4a6988a7c6e52b4a567594b3d2f110567594b3d2f1105675001f3e5d7c9bba001f3e5d7c9bba001f81a0bfdefd1c3b81a0bfdefd1c3b81a0486786a5c4e302486786a5c4e30248677392b1d0ef0e2d7392b1d0ef0e2d73921d3c5b7a99b8d71d3c5b7a99b8d71d3c9ebddcfb1a39589ebddcfb1a39589ebd", "hex");
const expectedHash = "cf6f2a7d754ed7aee129aa14b8ebf49e19a03a5f1df44092da6b453a953e889f";

test("bundled histogram uses default opacities independently of source alpha", async () => {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  const command = createFfmpegCommand();
  const context = { command: "ffmpeg", fs, cwd: "/", env: {}, stdin: toByteSource(""),
    signal: AbortSignal.timeout(10000), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } } };
  const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrap",
    "-video_size", "4x4", "-framerate", "4", "-i", "/in"];
  try {
    for (const alpha of [undefined, 0, 255]) {
      const source = Buffer.from(input);
      if (alpha !== undefined) {
        for (let frame = 0; frame < 2; frame++) source.fill(alpha, frame * 64 + 48, (frame + 1) * 64);
      }
      await writeFuseFile(fs, "/in", source);
      const result = await command.execute({ ...context, args: [...args, "-vf", "histogram",
        "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"] });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 2 * 256 * 636 * 4);
      assert.equal(output[3], 178, "foreground opacity");
      assert.equal(output[7], 127, "background opacity");
      assert.equal(output[(200 * 256) * 4 + 3], 0, "RGB scale opacity");
      // Includes every RGB and alpha byte in both frames.
      assert.equal(createHash("sha256").update(output).digest("hex"), expectedHash);
    }
    const control = await command.execute({ ...context, args: [...args, "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", "gbrap", "-f", "rawvideo", "/control"] });
    assert.equal(control.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(errors).toString(), "");
    assert.deepEqual(await readFuseFile(fs, "/control"), await readFuseFile(fs, "/in"));
  } finally { await fs.destroy(); }
});
