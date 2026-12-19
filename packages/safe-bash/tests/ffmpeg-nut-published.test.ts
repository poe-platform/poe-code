import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const pixelFormat of ["yuv420p", "rgb24", "bgr24"]) {
  test(`bundled FFmpeg retains ${pixelFormat} video and PCM when muxing and copying NUT`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    // Recorded FFmpeg 5.1.4 witness: two 16x16 I420 frames at 25 fps,
    // with luma 57/181 and neutral chroma; copying preserves all 768 bytes.
    const video = pixelFormat === "yuv420p"
      ? Buffer.concat([57, 181].map(luma => Buffer.concat([Buffer.alloc(256, luma), Buffer.alloc(128, 128)])))
      : Buffer.from(Array.from({ length: 16 * 16 * 3 * 2 }, (_, i) => (i * 7 + 11) % 256));
    const audio = Buffer.from(Array.from({ length: 1280 }, (_, i) => i % 256));
    await writeFuseFile(fs, "/in", video);
    await writeFuseFile(fs, "/audio", audio);
    const input = `-f rawvideo -pixel_format ${pixelFormat} -video_size 16x16 -framerate 25 -i /in`;
    const muxed = await shell.exec(`ffmpeg -v error ${input} -c:v copy -f nut /video.nut`);
    assert.equal(muxed.exitCode, 0, muxed.stderr);
    const mixed = await shell.exec("ffmpeg -v error -i /video.nut -f s16le -ar 8000 -ac 1 -i /audio -map 0:v -map 1:a -c copy -f nut /mixed.nut");
    assert.equal(mixed.exitCode, 0, mixed.stderr);
    const copied = await shell.exec("ffmpeg -v error -i /mixed.nut -map 0 -c copy -f nut /copied.nut");
    assert.equal(copied.exitCode, 0, copied.stderr);
    const probe = await shell.exec("ffprobe -v error -show_streams -show_packets -of json /copied.nut");
    assert.equal(probe.exitCode, 0, probe.stderr);
    const { streams, packets } = JSON.parse(probe.stdout);
    assert.equal(streams.length, 2);
    assert.equal(streams[0].codec_name, "rawvideo");
    assert.equal(streams[0].pix_fmt, pixelFormat);
    if (pixelFormat === "yuv420p") assert.equal(streams[0].codec_tag_string, "I420");
    assert.deepEqual([streams[0].width, streams[0].height], [16, 16]);
    assert.equal(streams[0].r_frame_rate, "25/1");
    assert.equal(streams[1].codec_name, "pcm_s16le");
    assert.equal(streams[1].sample_rate, "8000");
    assert.equal(streams[1].channels, 1);
    assert.deepEqual(packets.filter((packet: { codec_type: string }) => packet.codec_type === "video")
      .map((packet: { pts_time: string; size: string }) => [packet.pts_time, packet.size]),
    [["0.000000", String(video.length / 2)], ["0.040000", String(video.length / 2)]]);
    const decoded = await shell.exec(`ffmpeg -v error -i /copied.nut -map 0:v -pix_fmt ${pixelFormat} -fps_mode passthrough -f rawvideo /video.raw -map 0:a -c:a pcm_s16le -f s16le /audio.raw`);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/video.raw")), video);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/audio.raw")), audio);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), video);
  });
}

test("bundled FFmpeg keeps PCM-only NUT output working", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const audio = Buffer.from(Array.from({ length: 1280 }, (_, i) => i % 256));
  await writeFuseFile(fs, "/audio", audio);
  const muxed = await shell.exec("ffmpeg -v error -f s16le -ar 8000 -ac 1 -i /audio -c:a copy -f nut /audio.nut");
  assert.equal(muxed.exitCode, 0, muxed.stderr);
  const decoded = await shell.exec("ffmpeg -v error -i /audio.nut -c:a copy -f s16le /audio.raw");
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/audio.raw")), audio);
});
