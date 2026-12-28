import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import dejavuSans from "@poe-code/document-fonts/latin/DejaVuSans";
import { decodeFont } from "@poe-code/document-fonts/decode";

test("bundled ffmpeg rejects unknown drawtext FreeType flags and accepts valid flags", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", Buffer.alloc(128 * 96 * 3));
    await writeFuseFile(fs, "/DejaVuSans.ttf", decodeFont(dejavuSans));
    for (const flags of ["not_a_freetype_flag", "default", "no_hinting+no_bitmap"]) {
      const stderr: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "128x96",
          "-framerate", "1", "-i", "/in", "-vf",
          `drawtext=fontfile=/DejaVuSans.ttf:text=I:fontsize=20:fontcolor=white:x=8:y=8:ft_load_flags=${flags}`,
          "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        signal: AbortSignal.timeout(10000)
      });
      const diagnostic = Buffer.concat(stderr).toString();
      if (flags === "not_a_freetype_flag") {
        assert.notEqual(result.exitCode, 0);
        assert.ok(diagnostic.includes("ft_load_flags"), diagnostic);
        assert.ok(diagnostic.includes(flags), diagnostic);
        await assert.rejects(readFuseFile(fs, "/out"));
      } else {
        assert.equal(result.exitCode, 0, diagnostic);
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, 128 * 96 * 3);
        assert.ok(output.some(byte => byte !== 0), "valid flags must render text");
      }
    }
  } finally {
    await fs.destroy();
  }
});
