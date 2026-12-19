import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg noise keeps initial timestamps per stream and filter", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = readFileSync(new URL("../../safe-bash-command-ffmpeg/src/fixtures/gray-encode.mp4", import.meta.url));
  const probe = "ffprobe -v error -show_packets -show_data_hash sha256 -show_entries packet=stream_index,data_hash -of json";
  try {
    await writeFuseFile(fs, "/in.mp4", input);
    const original = await shell.exec(`${probe} /in.mp4`);
    assert.equal(original.exitCode, 0, original.stderr);
    const packets = JSON.parse(original.stdout).packets as { stream_index: number; data_hash: string }[];
    assert.equal(packets.length, 2);
    assert.notEqual(packets[0]!.data_hash, packets[1]!.data_hash);
    // Recorded FFmpeg packet selections: the fixture starts PTS and DTS at zero.
    for (const [filter, retained] of [
      ["noise=drop='eq(startpts,0)*eq(n,1)'", [0]],
      ["noise=drop='eq(startdts,0)*eq(n,1)'", [0]],
      ["noise=drop='eq(pts,startpts)'", [1]],
      ["noise=drop='eq(dts,startdts)'", [1]],
      ["noise=drop='eq(n,1)'", [0]],
      // Different nonzero origins survive dropping their first packet.
      ["setts=pts=PTS+100:dts=DTS+50,noise=drop='eq(startpts,100)*eq(startdts,50)*eq(n,0)'", [1]],
      // A later filter starts with its own first input packet.
      ["noise=drop='eq(n,0)',noise=drop='not(eq(pts,startpts)*eq(dts,startdts))'", [1]]
    ] as const) {
      const result = await shell.exec(`ffmpeg -y -v error -i /in.mp4 -c copy -bsf:v "${filter}" /out.mp4`);
      assert.equal(result.exitCode, 0, `${filter}: ${result.stderr}`);
      const output = await shell.exec(`${probe} /out.mp4`);
      assert.equal(output.exitCode, 0, output.stderr);
      assert.deepEqual(JSON.parse(output.stdout).packets, retained.map(index => packets[index]), filter);
    }
    const multiple = await shell.exec('ffmpeg -y -v error -i /in.mp4 -map 0:v -map 0:v -c copy '
      + '-bsf:v:0 "setts=pts=PTS+100:dts=DTS+50,noise=drop=\'eq(startpts,100)*eq(startdts,50)*eq(n,1)\'" '
      + '-bsf:v:1 "setts=pts=PTS+200:dts=DTS+150,noise=drop=\'eq(startpts,200)*eq(startdts,150)*eq(n,0)\'" /out.mp4');
    assert.equal(multiple.exitCode, 0, multiple.stderr);
    const output = await shell.exec(`${probe} /out.mp4`);
    assert.equal(output.exitCode, 0, output.stderr);
    assert.deepEqual(JSON.parse(output.stdout).packets, [packets[0], { ...packets[1], stream_index: 1 }]);

    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
