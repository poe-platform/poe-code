import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

type Packet = { pts_time: string; data_hash: string };
// Native FFmpeg/FFprobe 7.0.2 recordings; tests run entirely in memory.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-mp4-matroska-timing.json.gz", import.meta.url))).toString()) as {
  cases: { offset: string; inputHex: string; tracks: Packet[][]; videoOnly: Packet[] }[];
};

for (const row of fixture.cases) {
  for (const copyts of [false, true]) {
    for (const mapping of ["-map 0", "-map 0:a -map 0:v", "-map 0:v"]) {
      test(`bundled MP4 to Matroska preserves edits: offset=${row.offset}, copyts=${copyts}, ${mapping}`, async t => {
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
        t.after(async () => { await shell.dispose(); await fs.destroy(); });
        const input = Buffer.from(row.inputHex, "hex");
        await writeFuseFile(fs, "/in.mp4", input);
        const copied = await shell.exec(
          `ffmpeg -v error -y ${copyts ? "-copyts" : ""} -i /in.mp4 ${mapping} -c copy /out.mkv`);
        assert.equal(copied.exitCode, 0, copied.stderr);
        const probe = await shell.exec(
          "ffprobe -v error -show_packets -show_data_hash sha256 -show_entries packet=stream_index,pts_time,data_hash -of json /out.mkv");
        assert.equal(probe.exitCode, 0, probe.stderr);
        const packets = (JSON.parse(probe.stdout) as { packets: (Packet & { stream_index: number })[] }).packets;
        const expected = mapping === "-map 0:v" ? [row.videoOnly]
          : mapping === "-map 0" ? row.tracks : row.tracks.toReversed();
        assert.equal(packets.length, expected.reduce((count, track) => count + track.length, 0));
        for (const [index, track] of expected.entries()) {
          assert.deepEqual(packets.filter(packet => packet.stream_index === index)
            .map(({ pts_time, data_hash }) => ({ pts_time, data_hash })), track);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
      });
    }
  }
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }]) {
  test(`bundled MP4 to Matroska respects ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits }));
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = Buffer.from(fixture.cases[1]!.inputHex, "hex");
    await writeFuseFile(fs, "/in.mp4", input);
    const result = await shell.exec("ffmpeg -v error -i /in.mp4 -map 0 -c copy /out.mkv");
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /limit exceeded/);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
  });
}
