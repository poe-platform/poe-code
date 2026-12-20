import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg configures datascope's output link and emitted frames with square pixels.
for (const [filter, sar] of [
  ["datascope=size=40x72", "1/1"],
  ["setsar=3/2,datascope=size=40x72", "1/1"],
  ["setsar=3/2,datascope=size=40x72,setsar=sar*2", "2/1"],
  ["datascope=size=40x72,setsar=3/2", "3/2"],
  ["setsar=3/2", "3/2"]
] as const) {
  test(`bundled FFmpeg reports SAR ${sar} after ${filter}`, async () => {
    const input = Uint8Array.from({ length: 2 * 4 * 4 * 3 }, (_, i) => (17 * i) % 256);
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4",
          "-framerate", "4", "-i", "/in", "-vf", `${filter},showinfo`,
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const frames = stderr.split("\n").filter(line => line.includes("showinfo") && line.includes(" n:"));
      assert.equal(frames.length, 2, stderr);
      for (const frame of frames) assert.ok(frame.includes(` sar:${sar} `), frame);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, filter.includes("datascope") ? 2 * 40 * 72 * 3 : input.length);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    } finally { await fs.destroy(); }
  });
}
