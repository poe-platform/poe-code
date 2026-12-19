import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// AVI strh scale/rate/length, independently recorded from the fixture headers.
// VP9 has 36 pictures but 72 stream ticks. MP4 is the neighboring clock control.
for (const [filename, timeBase, ticks, duration, codec, width, height] of [
  ["vp9.avi", "1/24", 72, "3.000000", "vp9", 96, 64],
  ["bgr24.avi", "1/5", 4, "0.800000", "rawvideo", 3, 2],
  ["vprp-wide.avi", "1/600", 600, "1.000000", "h264", 64, 48],
  ["packet-positions-faststart.mp4", "1/10240", 10240, "1.000000", "h264", 32, 24]
] as const) for (const stdin of [false, true]) {
  it(`reports container stream ticks for ${filename}, stdin=${stdin}`, async () => {
    const bytes = readFileSync(new URL(`../../mp4-ast/src/fixtures/${filename}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      if (!stdin) await writeFuseFile(fs, `/${filename}`, bytes);
      const args = ["-v", "error", "-select_streams", "v", "-show_entries",
        "stream=time_base,duration_ts,duration,codec_name,width,height:format=format_name",
        "-of", "json", stdin ? "pipe:0" : `/${filename}`];
      const expected = { programs: [], stream_groups: [], streams: [{ time_base: timeBase,
        duration_ts: ticks, duration, codec_name: codec, width, height }],
        format: { format_name: filename.endsWith(".avi") ? "avi" : "mov,mp4,m4a,3gp,3g2,mj2" } };
      expect(JSON.parse(evalSyncFfprobe(bytes, args, () => bytes)!)).toEqual(expected);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), fs, cwd: "/", env: {},
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (stdin) for (let offset = 0; offset < bytes.length; offset += 127)
            yield bytes.subarray(offset, offset + 127);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual(expected);
    } finally {
      await fs.destroy();
    }
  });
}
