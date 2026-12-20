import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded APNG delays: 0/10, 1/10, 2/0. A zero denominator means 100.
const apng = Buffer.from("89504e470d0a1a0a0000000d4948445200000004000000040806000000a9f19e7e000000086163544c000000030000000220e3dbec0000001a6663544c00000000000000040000000400000000000000000000000a00006a122a510000001249444154789c63d0adf0fd8f8c19481700000e481f11bb6d868a0000001a6663544c00000001000000040000000400000000000000000001000a0000cc01e935000000166664415400000002789c6308adf0fd8f8c1948170000670821911fb0a7ee0000001a6663544c00000003000000040000000400000000000000000002000000006ba0c5da000000166664415400000004789c63a8adf0fd8f8c1948170000bfc82411a6ae128b0000000049454e44ae426082", "hex");

for (const explicit of [false, true]) {
  for (const fps of [undefined, "15", "25"]) {
    test(`bundled FFprobe APNG default_fps=${fps ?? "implicit"}, explicit=${explicit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.apng", apng);
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: { maxInputBytes: 4096, maxOutputBytes: 8192 } }).execute({
          command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "apng"] : []),
            ...(fps === undefined ? [] : ["-default_fps", fps]), "-count_packets", "-count_frames",
            "-show_entries", "packet=pts,dts,duration:frame=pts,width,height:stream=time_base,nb_read_packets,nb_read_frames",
            "-of", "json", "/in.apng"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        // FFmpeg uses a 1/100000 clock and rounds 1/15 second to 6667 ticks.
        const first = fps === "25" ? 4000 : 6667;
        assert.deepEqual(JSON.parse(stdout), {
          packets_and_frames: [
            { type: "packet", pts: 0, dts: 0, duration: first },
            { type: "frame", pts: 0, width: 4, height: 4 },
            { type: "packet", pts: first, dts: first, duration: 10000 },
            { type: "frame", pts: first, width: 4, height: 4 },
            { type: "packet", pts: first + 10000, dts: first + 10000, duration: 2000 },
            { type: "frame", pts: first + 10000, width: 4, height: 4 }
          ],
          programs: [], stream_groups: [],
          streams: [{ time_base: "1/100000", nb_read_frames: "3", nb_read_packets: "3" }]
        });
      } finally { await fs.destroy(); }
    });
  }
}
