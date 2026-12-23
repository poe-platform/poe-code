import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded with native FFprobe 7.0.2: standalone MicroDVD has packet timing,
// but no declared stream duration/frame count or container start/duration.
const bytes = new TextEncoder().encode("{1}{1}25.0\n{25}{50}Hello world\n{75}{100}Second line\n");

for (const forced of [false, true]) for (const packets of [false, true]) {
  it(`omits undeclared MicroDVD metadata (forced=${forced}, packets=${packets})`, async () => {
    const args = ["-v", "error", ...(forced ? ["-f", "microdvd"] : []), "-count_packets",
      "-show_entries", "stream=codec_name,codec_type,time_base,start_pts,start_time,duration_ts,duration,nb_frames,nb_read_packets"
        + ":format=start_time,duration" + (packets ? ":packet=pts,pts_time,duration,duration_time" : ""),
      "-of", "json", "/in.sub"];
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      await writeFuseFile(fs, "/in.sub", bytes);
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
      expect(JSON.parse(output)).toEqual({
        ...(packets ? { packets: [
          { pts: 25, pts_time: "1.000000", duration: 25, duration_time: "1.000000" },
          { pts: 75, pts_time: "3.000000", duration: 25, duration_time: "1.000000" }
        ] } : {}),
        programs: [], stream_groups: [],
        streams: [{ codec_name: "microdvd", codec_type: "subtitle", time_base: "1/25",
          start_pts: 25, start_time: "1.000000", nb_read_packets: "2" }],
        format: {}
      });
      if (forced && !packets)
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(JSON.parse(output));
    } finally {
      await fs.destroy();
    }
  });
}
