import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

test("bundled FFprobe accepts a GIF maximum delay without clamping packet timing", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // Three 2×2 frames with authored delays 5, 14, 4 hundredths.
  await writeFuseFile(fs, "/in.gif", Buffer.from("47494638396102000200800000ff000000ff0021ff0b4e45545343415045322e30030102000021f90404050000002c0000000002000200000204044330050021f904040e0000002c00000000020002000002040cc110050021f90404040000002c000000000200020000020404433005003b", "hex"));
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", args: ["-v", "error", "-max_gif_delay", "7", "-count_packets", "-count_frames",
      "-show_entries", "packet=pts,dts,duration:frame=pts,width,height:stream=nb_read_packets,nb_read_frames", "-of", "json", "/in.gif"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const report = JSON.parse(stdout);
  assert.deepEqual(report.packets_and_frames, [
    { type: "packet", pts: 0, dts: 0, duration: 5 },
    { type: "frame", pts: 0, width: 2, height: 2 },
    { type: "packet", pts: 5, dts: 5, duration: 14 },
    { type: "frame", pts: 5, width: 2, height: 2 },
    { type: "packet", pts: 19, dts: 19, duration: 4 },
    { type: "frame", pts: 19, width: 2, height: 2 }
  ]);
  assert.deepEqual(report.streams, [{ nb_read_frames: "3", nb_read_packets: "3" }]);
});
