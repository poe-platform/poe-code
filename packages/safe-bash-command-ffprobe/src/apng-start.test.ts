import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2: summary starts are unknown; the first packet starts at zero.
for (const { frames, inputHex } of fixtures) {
  it(`keeps APNG summary starts unknown for ${frames} frames in memory SafeFS`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/clip.png", bytes);
      for (const demuxer of [[], ["-f", "apng"]]) {
        const args = ["-v", "error", ...demuxer, "-count_packets", "-show_entries",
          "stream=start_pts,start_time:format=start_time:packet=pts,pts_time", "-of", "json", "/clip.png"];
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({
          limits: { maxFrames: frames },
          onMetrics: metrics => expect(metrics.decodedFrames).toBe(frames)
        }).execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const expected = { programs: [], stream_groups: [], streams: [{}], format: {},
          packets: Array.from({ length: frames }, (_, index) => ({ pts: index * 40000, pts_time: (index / 25).toFixed(6) })) };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}
