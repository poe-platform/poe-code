import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4: two 4x4 frames at 5 fps become two 8x2 frames.
// Each top (left) eye moves beside its bottom (right) eye without changing samples.
for (const [format, inputHex, expectedHex, checksums] of [
  ["rgb24",
    "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75404b5647525d4e596455606b535e695a6570616c7768737e66717c6d7883747f8a7b869179848f808b9687929d8e99a4",
    "111c2718232e1f2a3526313c37424d3e495445505b4c5762242f3a2b3641323d4839444f4a5560515c6758636e5f6a75404b5647525d4e596455606b66717c6d7883747f8a7b8691535e695a6570616c7768737e79848f808b9687929d8e99a4",
    ["0x02cb0c90", "0xdab31560"]],
  ["gbrp",
    "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f4b5259605e656c7371787f86848b9299565d646b6970777e7c838a918f969da440474e55535a6168666d747b7980878e",
    "1c232a31424950572f363d44555c636a272e353c4d545b623a41484f60676e7511181f26373e454c242b32394a51585f4b52596071787f865e656c73848b9299565d646b7c838a916970777e8f969da440474e55666d747b535a61687980878e",
    ["0x2ef30c90", "0x06ea1560"]]
] as const) {
  for (const outputFormat of ["rawvideo", "framecrc"]) {
    test(`bundled stereo3d abl:sbsl preserves ${format} samples and timing in ${outputFormat}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const input = Buffer.from(inputHex, "hex");
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const result = await createFfmpegCommand({ limits: { maxInputBytes: 4096, maxOutputBytes: 4096 } }).execute({
          command: "ffmpeg", args: ["-hide_banner", "-nostats", "-v", "error",
            "-f", "rawvideo", "-pix_fmt", format, "-s", "4x4", "-r", "5", "-i", "/in",
            "-vf", "stereo3d=in=abl:out=sbsl", "-fps_mode", "passthrough",
            "-pix_fmt", format, "-f", outputFormat, "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        if (outputFormat === "rawvideo") {
          assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
        } else {
          const lines = output.toString().split("\n");
          assert.ok(lines.includes("#tb 0: 1/5"), output.toString());
          assert.ok(lines.includes("#dimensions 0: 8x2"), output.toString());
          assert.deepEqual(lines.filter(line => line && !line.startsWith("#"))
            .map(line => line.split(",").map(field => field.trim())),
          checksums.map((checksum, frame) => ["0", String(frame), String(frame), "1", "48", checksum]));
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
