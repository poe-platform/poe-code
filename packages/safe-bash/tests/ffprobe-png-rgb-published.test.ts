import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 pngdec.c assigns RGB and full range by default, including
// sRGB/gAMA-tagged PNGs; an explicit cICP limited-range flag takes precedence.
const cases = [
  {
    "name": "plain",
    "hex": "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a730000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082",
    "range": "pc"
  },
  {
    "name": "srgb-gamma",
    "hex": "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a730000000467414d410000b18f0bfc6105000000017352474200aece1ce90000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082",
    "range": "pc"
  },
  {
    "name": "limited",
    "hex": "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a73000000046349435001010000e274f2c00000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082",
    "range": "tv"
  }
];

for (const fixture of cases) {
  test(`bundled ffprobe reports ${fixture.name} PNG RGB space and range`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(fixture.hex, "hex");
    await writeFuseFile(fs, "/in.png", bytes);
    const command = createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } });
    for (const section of ["stream", "frame"]) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe",
        args: ["-v", "error", "-show_entries", `${section}=width,color_space,color_range`, "-of", "json", "/in.png"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout)[`${section}s`], [
        { width: 2, color_space: "gbr", color_range: fixture.range }
      ]);
    }
  });
}
