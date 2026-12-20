import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Three APNG frames, two authored plays. FFprobe emits an empty loop-boundary packet.
const apng = Buffer.from("89504e470d0a1a0a0000000d4948445200000004000000040806000000a9f19e7e000000086163544c000000030000000220e3dbec0000001a6663544c00000000000000040000000400000000000000000001000a0000577203e10000001249444154789c63d0adf0fd8f8c19481700000e481f11bb6d868a0000001a6663544c0000000100000004000000040000000000000000000100050000c75dae08000000166664415400000002789c6308adf0fd8f8c1948170000670821911fb0a7ee0000001a6663544c00000003000000040000000400000000000000000001000400002b0917d6000000166664415400000004789c63a8adf0fd8f8c1948170000bfc82411a6ae128b0000000049454e44ae426082", "hex");

test("bundled FFprobe stops APNG replay after the authored two plays", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.apng", apng);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: 4096, maxOutputBytes: 8192, timeoutMs: 5000
    } }).execute({
      command: "ffprobe", args: ["-v", "error", "-ignore_loop", "0", "-count_packets", "-count_frames",
        "-show_entries", "stream=time_base,nb_read_packets,nb_read_frames", "-of", "json", "/in.apng"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), {
      programs: [], stream_groups: [],
      streams: [{ time_base: "1/100000", nb_read_frames: "6", nb_read_packets: "7" }]
    });
  } finally { await fs.destroy(); }
});
