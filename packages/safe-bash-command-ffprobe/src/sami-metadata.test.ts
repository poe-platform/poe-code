import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2: SAMI cue ends do not declare duration or frame count.
const bytes = new TextEncoder().encode(
  "<SAMI><BODY><SYNC Start=1000><P>Hello world<SYNC Start=3000><P>Second line</BODY></SAMI>"
);

for (const forced of [false, true]) {
  it(`omits undeclared SAMI metadata while retaining observed packets (forced=${forced})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.smi", bytes);
      for (const packets of [false, true]) {
        const args = ["-v", "error", ...(forced ? ["-f", "sami"] : []), "-count_packets",
          "-show_entries", "stream=index,codec_type,time_base,start_pts,start_time,duration_ts,duration,nb_frames,nb_read_packets"
            + ":format=format_name,start_time,duration" + (packets ? ":packet=codec_type,stream_index,pts,pts_time,size" : ""),
          "-of", "json", "/in.smi"];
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
            { codec_type: "subtitle", stream_index: 0, pts: 1000, pts_time: "1.000000", size: "31" },
            { codec_type: "subtitle", stream_index: 0, pts: 3000, pts_time: "3.000000", size: "31" }
          ] } : {}),
          programs: [], stream_groups: [],
          streams: [{ index: 0, codec_type: "subtitle", time_base: "1/1000",
            start_pts: 1000, start_time: "1.000000", nb_read_packets: "2" }],
          format: { format_name: "sami" }
        };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}
