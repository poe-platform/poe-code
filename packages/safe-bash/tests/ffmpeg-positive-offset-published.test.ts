import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const format of ["yuv420p", "gray", "yuv444p"]) {
  test(`bundled ffmpeg preserves delayed MP4 pictures in ${format}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      const frameSize = format === "gray" ? 256 : format === "yuv420p" ? 384 : 768;
      const input = Buffer.alloc(frameSize * 8, 128);
      for (let index = 0; index < 8; index++) input.fill(32 + index * 20, index * frameSize, index * frameSize + 256);
      await writeFuseFile(fs, "/in.raw", input);
      let baseline: Uint8Array | undefined;
      for (const offset of [0, .25, .5, 1, 2]) {
        const encoded = await shell.exec(`ffmpeg -y -v error -f rawvideo -pix_fmt ${format} -s 16x16 -r 4 -i /in.raw -vf setpts=PTS+${offset}/TB:strip_fps=0 -fps_mode passthrough -c:v libx264 -crf 0 -bf 0 /out.mp4`);
        assert.equal(encoded.exitCode, 0, encoded.stderr);
        const probe = await shell.exec("ffprobe -count_frames -count_packets -show_frames -show_entries stream=start_time,duration,nb_read_frames,nb_read_packets:frame=pts_time -of json /out.mp4");
        assert.equal(probe.exitCode, 0, probe.stderr);
        const report = JSON.parse(probe.stdout);
        assert.equal(Number(report.streams[0].nb_read_frames), 8);
        assert.equal(Number(report.streams[0].nb_read_packets), 8);
        assert.equal(Number(report.streams[0].start_time), offset);
        assert.equal(Number(report.streams[0].duration), 2);
        assert.deepEqual(report.frames.map((frame: { pts_time: string }) => Number(frame.pts_time)),
          Array.from({ length: 8 }, (_, index) => offset + index / 4));
        for (const copyts of ["", "-copyts"]) {
          const decoded = await shell.exec(`ffmpeg -y -v error ${copyts} -i /out.mp4 -pix_fmt ${format} -fps_mode passthrough -f rawvideo /decoded.raw`);
          assert.equal(decoded.exitCode, 0, decoded.stderr);
          const output = await readFuseFile(fs, "/decoded.raw");
          assert.equal(output.length, input.length, `${offset} seconds, ${copyts}`);
          baseline ??= output;
          assert.deepEqual(output, baseline);
        }
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("bundled ffmpeg retains every displayed picture when flattening fragmented MP4", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    // Two H.264 tracks with composition delay and different presentation starts.
    await writeFuseFile(fs, "/in.mp4", readFileSync(new URL("./fixtures/media/fragmented-two-tracks.mp4", import.meta.url)));
    for (const copyts of ["", "-copyts"]) {
      const copied = await shell.exec(`ffmpeg -y -v error ${copyts} -i /in.mp4 -map 0 -map_metadata 0 -c copy -movflags +faststart /out.mp4`);
      assert.equal(copied.exitCode, 0, copied.stderr);
      for (const [track, count] of [24, 20].entries()) {
        const pictures: string[][] = [];
        for (const file of ["in", "out"]) {
          const decoded = await shell.exec(`ffmpeg -y -v error -copyts -i /${file}.mp4 -map 0:v:${track} -vf null -fps_mode passthrough -f framemd5 /frames.md5`);
          assert.equal(decoded.exitCode, 0, decoded.stderr);
          const rows = Buffer.from(await readFuseFile(fs, "/frames.md5")).toString().split("\n")
            .filter(line => line && !line.startsWith("#"));
          assert.equal(rows.length, count, `${file} track ${track}, ${copyts}`);
          pictures.push(rows.map(line => line.split(",").at(-1)!));
        }
        assert.deepEqual(pictures[1], pictures[0]);
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
