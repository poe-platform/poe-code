import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2: counting packets supplies no APNG nb_frames, duration_ts, or bit_rate.
for (const { frames, inputHex, stream } of fixtures) {
  it(`omits inferred APNG frame count, duration ticks, and bitrate for ${frames} frames with and without packet counting`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/clip.png", bytes);
      for (const options of [[], ["-f", "apng"]]) {
        for (const count of [false, true]) {
          const args = ["-v", "error", ...options, ...(count ? ["-count_packets"] : []),
            "-show_entries", "stream=nb_frames,duration_ts,bit_rate,nb_read_packets", "-of", "json", "/clip.png"];
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
            signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {} },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          expect(result.exitCode, stderr).toBe(0);
          expect(stderr).toBe("");
          const expected = { programs: [], stream_groups: [], streams: [count ? stream : {}] };
          expect(JSON.parse(stdout)).toEqual(expected);
          expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
        }
      }
    } finally { await fs.destroy(); }
  });
}
