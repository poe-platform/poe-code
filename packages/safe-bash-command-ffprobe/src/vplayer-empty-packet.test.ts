import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2: an empty timed VPlayer line is still a demux packet.
const bytes = new TextEncoder().encode("0:00:01:Hello world\n0:00:03:Second line\n0:00:05:\n");

for (const forced of [false, true]) {
  it(`counts the empty VPlayer packet (forced=${forced})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.txt", bytes);
      for (const packets of [false, true]) {
        const args = ["-v", "error", ...(forced ? ["-f", "vplayer"] : []), "-count_packets",
          "-show_entries", "stream=nb_frames,nb_read_packets"
            + (packets ? ":packet=pts,pts_time,duration,duration_time,size" : ""),
          "-of", "json", "/in.txt"];
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: 1024, maxOutputBytes: 4096, maxCpuMs: 1000
        } }).execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const expected = {
          ...(packets ? { packets: [
            { pts: 100, pts_time: "1.000000", duration: 200, duration_time: "2.000000", size: "11" },
            { pts: 300, pts_time: "3.000000", duration: 200, duration_time: "2.000000", size: "11" },
            { pts: 500, pts_time: "5.000000", duration: -1, duration_time: "-0.010000", size: "0" }
          ] } : {}),
          programs: [], stream_groups: [], streams: [{ nb_read_packets: "3" }]
        };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}
