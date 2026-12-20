import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 WASM outputs: four 2x2 frames at 4 fps.
// Each command takes effect before its triggering frame and persists until replaced.
const inputs = {
  "yuv420p": "0540c0fa28c80843c3f72cc40b46c6f430c00e49c9f134bc",
  "yuv444p": "0540c0fa2835424fc8bdb2a70843c3f72c394653c4b9aea30b46c6f4303d4a57c0b5aa9f0e49c9f134414e5bbcb1a69b"
};

const cases = [
  ["0.25 hue s 0;0.5 hue b 0;",
    "0540c0fa80800843c3f780800b46c6f480800e49c9f18080",
    "0540c0fa80808080808080800843c3f780808080808080800b46c6f480808080808080800e49c9f18080808080808080"],
  ["0.25 hue s 1;",
    "0540c0fa80800843c3f72cc40b46c6f430c00e49c9f134bc",
    "0540c0fa80808080808080800843c3f72c394653c4b9aea30b46c6f4303d4a57c0b5aa9f0e49c9f134414e5bbcb1a69b"],
  ["0.25 hue s 0.5;",
    "0540c0fa80800843c3f756a20b46c6f458a00e49c9f15a9e",
    "0540c0fa80808080808080800843c3f7565d636aa29d97920b46c6f4585f656ca09b95900e49c9f15a61676e9e99938e"],
  ["0.25 hue s 1;0.5 hue s 0;0.75 hue s 0.5;",
    "0540c0fa80800843c3f72cc40b46c6f480800e49c9f15a9e",
    "0540c0fa80808080808080800843c3f72c394653c4b9aea30b46c6f480808080808080800e49c9f15a61676e9e99938e"],
  ["0.25 hue b 2;",
    "0540c0fa80803b76f6ff80803e79f9ff8080417cfcff8080",
    "0540c0fa80808080808080803b76f6ff80808080808080803e79f9ff8080808080808080417cfcff8080808080808080"],
  ["0.25 hue b 2;0.5 hue b -2;0.75 hue b 0;",
    "0540c0fa80803b76f6ff8080001393c180800e49c9f18080",
    "0540c0fa80808080808080803b76f6ff8080808080808080001393c180808080808080800e49c9f18080808080808080"],
] as const;

for (const [formatIndex, format] of (["yuv420p", "yuv444p"] as const).entries()) {
  test(`bundled ffmpeg applies runtime hue saturation and brightness to ${format}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(inputs[format], "hex");
    try {
      await writeFuseFile(fs, "/in", input);
      for (const [schedule, ...expected] of cases) {
        let stderr = "";
        let reserved = 0;
        let peakReserved = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "2x2", "-framerate", "4", "-i", "/in", "-vf",
            `sendcmd=c='${schedule}',hue=s=0,showinfo`,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) {
            reserved += bytes;
            peakReserved = Math.max(peakReserved, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, `${schedule}: ${stderr}`);
        assert.ok(peakReserved > 0, "command accounts for runtime memory");
        assert.equal(reserved, 0, "command releases runtime memory");
        assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected[formatIndex], schedule);
        const times = stderr.split("\n").filter(line => line.includes(" pts_time:"))
          .map(line => Number(line.split("pts_time:")[1]!.trimStart().split(" ")[0]));
        assert.deepEqual(times, [0, 0.25, 0.5, 0.75], `${schedule}: frame timestamps`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
