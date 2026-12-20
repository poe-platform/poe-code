import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe results: fast delays 1/60, 1/24, 1/10; near delays 2/49, 2/50, 1/24.
// APNG compares integer fps: 49/2 truncates to 24, while 50/2 exceeds the cap.
const fixtures = [
  {
    name: "fast",
    inputHex: "89504e470d0a1a0a0000000d4948445200000004000000040806000000a9f19e7e000000086163544c000000030000000220e3dbec0000001a6663544c00000000000000040000000400000000000000000001003c000077949ac30000001249444154789c63d0adf0fd8f8c19481700000e481f11bb6d868a0000001a6663544c0000000100000004000000040000000000000000000100180000d3a39e2b000000166664415400000002789c6308adf0fd8f8c1948170000670821911fb0a7ee0000001a6663544c00000003000000040000000400000000000000000001000a000021973adc000000166664415400000004789c63a8adf0fd8f8c1948170000bfc82411a6ae128b0000000049454e44ae426082",
    options: ["-max_fps", "24"],
    durations: [6667, 4167, 10000]
  },
  {
    name: "near",
    inputHex: "89504e470d0a1a0a0000000d4948445200000004000000040806000000a9f19e7e000000086163544c000000030000000220e3dbec0000001a6663544c000000000000000400000004000000000000000000020031000038ec73400000001249444154789c63d0adf0fd8f8c19481700000e481f11bb6d868a0000001a6663544c0000000100000004000000040000000000000000000200320000a1d927cd000000166664415400000002789c6308adf0fd8f8c1948170000670821911fb0a7ee0000001a6663544c00000003000000040000000400000000000000000001001800003e354dc2000000166664415400000004789c63a8adf0fd8f8c1948170000bfc82411a6ae128b0000000049454e44ae426082",
    options: ["-max_fps", "24", "-default_fps", "20"],
    durations: [4082, 5000, 4167]
  }
];

for (const { name, inputHex, options, durations } of fixtures) {
  for (const explicit of [false, true]) {
    test(`bundled FFprobe APNG max_fps: ${name}, explicit=${explicit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.apng", Buffer.from(inputHex, "hex"));
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: { maxInputBytes: 4096, maxOutputBytes: 8192 } }).execute({
          command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "apng"] : []), ...options,
            "-count_packets", "-count_frames", "-show_entries",
            "packet=pts,dts,duration:frame=pts,width,height:stream=time_base,nb_read_packets,nb_read_frames",
            "-of", "json", "/in.apng"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        let pts = 0;
        const packetsAndFrames = durations.flatMap(duration => {
          const rows = [
            { type: "packet", pts, dts: pts, duration },
            { type: "frame", pts, width: 4, height: 4 }
          ];
          pts += duration;
          return rows;
        });
        assert.deepEqual(JSON.parse(stdout), {
          packets_and_frames: packetsAndFrames,
          programs: [], stream_groups: [],
          streams: [{ time_base: "1/100000", nb_read_frames: "3", nb_read_packets: "3" }]
        });
      } finally { await fs.destroy(); }
    });
  }
}
