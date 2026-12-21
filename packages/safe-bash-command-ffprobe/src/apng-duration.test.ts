import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2 omits both summary durations, even with packet counting.
for (const { frames, inputHex, stream } of fixtures) {
  it(`omits APNG stream and format durations while preserving ${frames} packet timings`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/clip.png", bytes);
      for (const options of [[], ["-f", "apng"]]) {
        const args = ["-v", "error", ...options, "-count_packets", "-show_entries",
          "stream=duration,duration_ts,nb_read_packets:format=duration:packet=pts_time,duration_time",
          "-of", "json", "/clip.png"];
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({
          limits: { maxFrames: frames, maxDurationSeconds: frames / 25 },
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
        const expected = {
          programs: [], stream_groups: [], streams: [stream], format: {},
          packets: Array.from({ length: frames }, (_, index) => ({
            pts_time: (index / 25).toFixed(6), duration_time: "0.040000"
          }))
        };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}
