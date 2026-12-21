import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-average-rate.json" with { type: "json" };

// The complete delay matrix belongs to mp4-ast; cover both command paths here.
for (const fixture of [fixtures[0]!, fixtures[10]!]) {
  it(`reports the recorded average rate in memory SafeFS for ${fixture.name}`, async () => {
    const bytes = Buffer.from(fixture.inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/clip.png", bytes);
      const args = ["-v", "error", "-f", "apng", "-count_packets", "-show_entries",
        "stream=avg_frame_rate,duration_ts,nb_frames,nb_read_packets", "-of", "json", "/clip.png"];
      let stdout = "", stderr = "";
      const command = createFfprobeCommand({
        limits: { maxFrames: Number(fixture.stream.nb_read_packets), maxDurationSeconds: 1 },
        onMetrics: metrics => expect(metrics.decodedFrames).toBe(Number(fixture.stream.nb_read_packets))
      });
      const result = await command.execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      const expected = { programs: [], stream_groups: [], streams: [{
        avg_frame_rate: fixture.stream.avg_frame_rate, nb_read_packets: fixture.stream.nb_read_packets
      }] };
      expect(JSON.parse(stdout)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    } finally { await fs.destroy(); }
  });
}
