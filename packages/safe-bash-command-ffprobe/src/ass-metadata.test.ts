import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded with native FFprobe 7.0.2: cue ends and counted packets do not
// declare stream duration, frame count, or container timing for standalone ASS.
const bytes = readFileSync(new URL("./fixtures/standalone.ass", import.meta.url));

for (const forced of [false, true]) for (const packets of [false, true]) {
  it(`omits undeclared ASS metadata (forced=${forced}, packets=${packets})`, async () => {
    const args = ["-v", "error", ...(forced ? ["-f", "ass"] : []), "-count_packets",
      "-show_entries", "stream=codec_name,codec_type,time_base,start_pts,start_time,duration_ts,duration,nb_frames,nb_read_packets"
        + ":format=start_time,duration" + (packets ? ":packet=pts,pts_time,duration,duration_time,size,data_hash" : ""),
      "-show_data_hash", "md5", "-of", "json", "/in.ass"];
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      await writeFuseFile(fs, "/in.ass", bytes);
      const result = await createFfprobeCommand({ limits: {
        maxCpuMs: 5000, maxMemoryBytes: 64 * 1024 * 1024,
        maxInputBytes: 2 * 1024 * 1024, maxOutputBytes: 2 * 1024 * 1024
      } }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      const expected = {
        ...(packets ? { packets: [
          { pts: 125, pts_time: "1.250000", duration: 75, duration_time: "0.750000",
            size: "31", data_hash: "MD5:1f554061cbfd51933214924d1c0e5de7" },
          { pts: 300, pts_time: "3.000000", duration: 150, duration_time: "1.500000",
            size: "31", data_hash: "MD5:34e20e9489e057aedff2eee86d77c19e" }
        ] } : {}),
        programs: [], stream_groups: [],
        streams: [{ codec_name: "ass", codec_type: "subtitle", time_base: "1/100",
          start_pts: 125, start_time: "1.250000", nb_read_packets: "2" }],
        format: {}
      };
      expect(JSON.parse(output)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    } finally {
      await fs.destroy();
    }
  });
}
