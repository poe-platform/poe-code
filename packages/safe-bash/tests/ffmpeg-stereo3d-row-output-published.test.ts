import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4: two side-by-side 4x4 frames become two interleaved 2x8 frames.
for (const [format, order, inputHex, expectedHex, checksums] of [
  ["rgb24", "irl", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75404b5647525d4e596455606b535e695a6570616c7768737e66717c6d7883747f8a7b869179848f808b9687929d8e99a4", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75404b5647525d4e596455606b535e695a6570616c7768737e66717c6d7883747f8a7b869179848f808b9687929d8e99a4", ["0xf80c0c90", "0xd0031560"]],
  ["rgb24", "irr", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75404b5647525d4e596455606b535e695a6570616c7768737e66717c6d7883747f8a7b869179848f808b9687929d8e99a4", "1f2a3526313c111c2718232e323d4839444f242f3a2b364145505b4c576237424d3e495458636e5f6a754a5560515c674e596455606b404b5647525d616c7768737e535e695a6570747f8a7b869166717c6d788387929d8e99a479848f808b96", ["0xffec0c90", "0xd7e31560"]],
  ["gbrp", "irl", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f4b5259605e656c7371787f86848b9299565d646b6970777e7c838a918f969da440474e55535a6168666d747b7980878e", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f4b5259605e656c7371787f86848b9299565d646b6970777e7c838a918f969da440474e55535a6168666d747b7980878e", ["0x2b630c90", "0x035a1560"]],
  ["gbrp", "irr", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f4b5259605e656c7371787f86848b9299565d646b6970777e7c838a918f969da440474e55535a6168666d747b7980878e", "2a311c233d442f3650574249636a555c353c272e484f3a415b624d546e7560671f2611183239242b454c373e585f4a5159604b526c735e657f8671789299848b646b565d777e69708a917c839da48f964e5540476168535a747b666d878e7980", ["0x2e030c90", "0x05fa1560"]]
] as const) {
  for (const outputFormat of ["rawvideo", "framecrc"]) {
    test(`bundled stereo3d sbsl:${order} preserves ${format} samples and timing in ${outputFormat}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const input = Buffer.from(inputHex, "hex");
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const result = await createFfmpegCommand({ limits: { maxInputBytes: 4096, maxOutputBytes: 4096 } }).execute({
          command: "ffmpeg", args: ["-hide_banner", "-nostats", "-v", "error",
            "-f", "rawvideo", "-pix_fmt", format, "-s", "4x4", "-r", "5", "-i", "/in",
            "-vf", `stereo3d=in=sbsl:out=${order}`, "-fps_mode", "passthrough",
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
          assert.ok(lines.includes("#dimensions 0: 2x8"), output.toString());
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
