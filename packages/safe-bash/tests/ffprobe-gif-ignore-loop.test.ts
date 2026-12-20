import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

test("bundled FFprobe honors seekable GIF loops for packets and decoded frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.gif", Buffer.from("47494638396102000200800000ff000000ff0021ff0b4e45545343415045322e30030102000021f90404040000002c0000000002000200000204044330050021f90404050000002c00000000020002000002040cc110050021f90404060000002c000000000200020000020404433005003b", "hex"));
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", args: ["-v", "error", "-ignore_loop", "0", "-count_packets", "-count_frames",
      "-show_entries", "packet=pts,dts,duration:frame=pts,width,height:stream=nb_read_packets,nb_read_frames", "-of", "json", "/in.gif"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const report = JSON.parse(stdout);
  let pts = 0;
  assert.deepEqual(report.packets_and_frames, [4, 5, 6, 4, 5, 6].flatMap(duration => {
    const rows = [{ type: "packet", pts, dts: pts, duration }, { type: "frame", pts, width: 2, height: 2 }];
    pts += duration;
    return rows;
  }));
  assert.deepEqual(report.streams, [{ nb_read_frames: "6", nb_read_packets: "6" }]);
});
