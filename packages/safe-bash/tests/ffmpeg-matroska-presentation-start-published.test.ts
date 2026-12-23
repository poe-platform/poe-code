import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

type Packet = { pts_time: string; dts_time: string; flags: string; size: string; data_hash: string };
// Native FFmpeg/FFprobe 7.0.2 recordings. The shifted input retains video
// preroll at PTS 0 despite its 61 ms presentation start. No native tools run here.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-matroska-presentation-start.json.gz", import.meta.url))).toString()) as {
  name: string; inputHex: string; start: string;
  streams: { codec_name: string; start_time: string }[];
  defaultPackets: Packet[][]; copytsPackets: Packet[][];
}[];

for (const fixture of fixtures) {
  test(`bundled Matroska copy uses the presentation start: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/mid.mkv", input);
    const start = await shell.exec(
      "ffprobe -v error -show_entries format=start_time:stream=codec_name,start_time -of json /mid.mkv");
    assert.equal(start.exitCode, 0, start.stderr);
    const metadata = JSON.parse(start.stdout);
    assert.deepEqual(metadata.format, { start_time: fixture.start });
    assert.deepEqual(metadata.streams, fixture.streams);

    for (const copyts of [false, true]) {
      const result = await shell.exec(
        `ffmpeg -v error -y ${copyts ? "-copyts" : ""} -i /mid.mkv -map 0 -c copy -video_track_timescale 12000 /out.mp4`);
      assert.equal(result.exitCode, 0, result.stderr);
      const probe = await shell.exec(
        "ffprobe -v error -show_packets -show_data_hash sha256 -show_entries packet=stream_index,pts_time,dts_time,flags,size,data_hash -of json /out.mp4");
      assert.equal(probe.exitCode, 0, probe.stderr);
      const packets = (JSON.parse(probe.stdout) as { packets: (Packet & { stream_index: number })[] }).packets;
      const expected = copyts ? fixture.copytsPackets : fixture.defaultPackets;
      assert.equal(packets.length, expected.reduce((count, track) => count + track.length, 0));
      for (const [index, track] of expected.entries()) {
        assert.deepEqual(packets.filter(packet => packet.stream_index === index)
          .map(({ pts_time, dts_time, flags, size, data_hash }) => ({ pts_time, dts_time, flags, size, data_hash })),
        track, `stream ${index}, copyts=${copyts}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/mid.mkv")), input);
    }
  });
}
