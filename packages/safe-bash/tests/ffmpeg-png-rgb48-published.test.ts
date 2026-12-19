import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 PNG recording: 3x2 RGB pixels with boundary words
// (0, 1, 257), (32768, 65534, 65535), repeated three times.
const png16 = Buffer.from(
  "89504e470d0a1a0a0000000d494844520000000300000002100200000042862d0e0000000970485973000000000000000100847917730000001c49444154789c636060606064646c60f8ffefff7f089b019903610300cd800d7b3c2273170000000049454e44ae426082", "hex");
const rgb48 = Buffer.from("0000000101018000fffeffff".repeat(3), "hex");

for (const [name, input, format, expected] of [
  ["PNG RGB48", png16, "rgb48be", rgb48],
  ["PNG native depth", png16, undefined, rgb48],
  ["PPM RGB48", Buffer.concat([Buffer.from("P6\n3 2\n65535\n"), rgb48]), "rgb48be", rgb48],
  ["PNG RGB24", Buffer.from("89504e470d0a1a0a0000000d49484452000000030000000208020000001216f14d0000001549444154789c636060646af8f71f483240282009003d2f07814f26f7300000000049454e44ae426082", "hex"),
    "rgb24", Buffer.from("00010280feff".repeat(3), "hex")],
  ["PNG RGBA", Buffer.from("89504e470d0a1a0a0000000d49484452000000030000000208060000009d74661a0000001749444154789c63606064626ef8f7ff1f8866803140340070010a84887bd0e30000000049454e44ae426082", "hex"),
    "rgba", Buffer.from("0001020380fefffe".repeat(3), "hex")]
] as const) {
  test(`bundled ffmpeg preserves exact ${name} samples`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/encoded", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-i", "/encoded", "-frames:v", "1",
          ...(format ? ["-pix_fmt", format] : []), "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    } finally {
      await fs.destroy();
    }
  });
}
