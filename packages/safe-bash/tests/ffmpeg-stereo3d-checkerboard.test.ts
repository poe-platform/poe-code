import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 outputs: two 4x4 frames at 5 fps, retaining every eye sample.
for (const [pixelFormat, order, input, expected, checksums] of [
  ["rgb24", "chl", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75404b5647525d4e596455606b535e695a6570616c7768737e66717c6d7883747f8a7b869179848f808b9687929d8e99a4", "111c271f2a3518232e26313c323d48242f3a39444f2b364137424d45505b3e49544c576258636e4a55605f6a75515c67404b564e596447525d55606b616c77535e6968737e5a657066717c747f8a6d78837b869187929d79848f8e99a4808b96", [4211084432, 3539408224]],
  ["rgb24", "chr", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75404b5647525d4e596455606b535e695a6570616c7768737e66717c6d7883747f8a7b869179848f808b9687929d8e99a4", "1f2a35111c2726313c18232e242f3a323d482b364139444f45505b37424d4c57623e49544a556058636e515c675f6a754e5964404b5655606b47525d535e69616c775a657068737e747f8a66717c7b86916d788379848f87929d808b968e99a4", [4211084432, 3539408224]],
  ["gbrp", "chl", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f4b5259605e656c7371787f86848b9299565d646b6970777e7c838a918f969da440474e55535a6168666d747b7980878e", "1c2a23313d2f44364250495763556a5c27352e3c483a4f414d5b54626e607567111f18263224392b37453e4c584a5f514b5952606c5e7365717f78869284998b56645d6b77697e707c8a83919d8fa496404e47556153685a66746d7b87798e80", [744426640, 72750432]],
  ["gbrp", "chr", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f4b5259605e656c7371787f86848b9299565d646b6970777e7c838a918f969da440474e55535a6168666d747b7980878e", "2a1c31232f3d36445042574955635c6a35273c2e3a48414f5b4d6254606e67751f11261824322b3945374c3e4a58515f594b60525e6c65737f71867884928b9964566b5d6977707e8a7c91838f9d96a44e40554753615a6874667b6d7987808e", [744426640, 72750432]]
] as const) {
  test(`bundled ffmpeg stereo3d sbsl:${order} preserves ${pixelFormat} checkerboard pixels and timing`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", Buffer.from(input, "hex"));
      for (const format of ["rawvideo", "framecrc"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg",
          args: ["-hide_banner", "-nostats", "-v", "info", "-y", "-f", "rawvideo", "-pix_fmt", pixelFormat,
            "-s", "4x4", "-r", "5", "-i", "/in", "-vf", `stereo3d=in=sbsl:out=${order}`,
            "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        if (format === "rawvideo") {
          assert.deepEqual(output, Buffer.from(expected, "hex"));
        } else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes("#dimensions 0: 4x4"), output.toString());
          assert.ok(lines.includes("#tb 0: 1/5"), output.toString());
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
            checksums.map((checksum, index) => [0, index, index, 1, 48, checksum]));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), Buffer.from(input, "hex"));
    } finally {
      await fs.destroy();
    }
  });
}
