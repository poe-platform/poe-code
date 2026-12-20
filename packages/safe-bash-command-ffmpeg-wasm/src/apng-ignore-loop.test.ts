import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Three frames with delays 1/10, 1/5, 1/4; acTL declares two plays.
const apng = Buffer.from("89504e470d0a1a0a0000000d4948445200000004000000040806000000a9f19e7e000000086163544c000000030000000220e3dbec0000001a6663544c00000000000000040000000400000000000000000001000a0000577203e10000001249444154789c63d0adf0fd8f8c19481700000e481f11bb6d868a0000001a6663544c0000000100000004000000040000000000000000000100050000c75dae08000000166664415400000002789c6308adf0fd8f8c1948170000670821911fb0a7ee0000001a6663544c00000003000000040000000400000000000000000001000400002b0917d6000000166664415400000004789c63a8adf0fd8f8c1948170000bfc82411a6ae128b0000000049454e44ae426082", "hex");

for (const explicit of [false, true]) {
  for (const ignore of [undefined, "1", "0"]) for (const findStreamInfo of [true, false]) {
    test(`FFprobe APNG ignore_loop=${ignore ?? "default"}, explicit=${explicit}, findStreamInfo=${findStreamInfo}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.apng", apng);
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: 4096, maxOutputBytes: 8192, timeoutMs: 5000
        } }).execute({
          command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "apng"] : []),
            ...(ignore === undefined ? [] : ["-ignore_loop", ignore]),
            ...(findStreamInfo ? [] : ["-nofind_stream_info"]),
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
        const pts = ignore === "0" ? [0, 10000, 30000, 55000, 65000, 85000] : [0, 10000, 30000];
        const durations = [10000, 20000, 25000];
        // Native FFprobe 8.0.1 emits an empty packet at the loop boundary.
        const records: object[] = pts.flatMap((pts, index) => [
          { type: "packet", pts, dts: pts, duration: durations[index % 3] },
          { type: "frame", pts, width: 4, height: 4 }
        ]);
        if (ignore === "0") records.splice(6, 0, { type: "packet" });
        assert.deepEqual(JSON.parse(stdout), {
          packets_and_frames: records,
          programs: [], stream_groups: [],
          streams: [{ time_base: "1/100000", nb_read_frames: String(pts.length), nb_read_packets: String(ignore === "0" ? 7 : 3) }]
        });
      } finally { await fs.destroy(); }
    });
  }
}
