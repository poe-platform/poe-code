import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const [subsampling, samples] of [[420, 12], [422, 16], [444, 24]] as const) {
  for (const depth of [9, 10, 12, 14, 16]) {
    test(`bundled ffmpeg preserves both C${subsampling}p${depth} Y4M frames`, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
      try {
        // Two 4x2 frames with alternating limited-range black/white luma and neutral chroma.
        // C420p9 reproduces the original 24-byte frame payloads exactly.
        const payloads = [0, 1].map(frame => {
          const bytes = Buffer.alloc(samples * 2);
          for (let sample = 0; sample < samples; sample++) {
            const value = sample < 8 ? ((sample + frame) % 2 ? 470 : 32) : 256;
            bytes.writeUInt16LE(value << (depth - 9), sample * 2);
          }
          return bytes;
        });
        const input = Buffer.concat([
          Buffer.from(`YUV4MPEG2 W4 H2 F24000:1001 Ip A2:1 C${subsampling}p${depth}\n`),
          ...payloads.flatMap(bytes => [Buffer.from("FRAME\n"), bytes])
        ]);
        await writeFuseFile(fs, "/in.y4m", input);

        const probe = await shell.exec("ffprobe -v error -count_frames -show_entries stream=width,height,pix_fmt,sample_aspect_ratio,r_frame_rate,nb_read_frames:frame=pts,width,height,pix_fmt -of json /in.y4m");
        assert.equal(probe.exitCode, 0, probe.stderr);
        assert.equal(probe.stderr, "");
        const { streams, frames } = JSON.parse(probe.stdout);
        assert.deepEqual(streams, [{ width: 4, height: 2, pix_fmt: `yuv${subsampling}p${depth}le`,
          sample_aspect_ratio: "2:1", r_frame_rate: "24000/1001", nb_read_frames: "2" }]);
        assert.deepEqual(frames, [0, 1].map(pts => ({ pts, width: 4, height: 2,
          pix_fmt: `yuv${subsampling}p${depth}le` })));

        const copy = await shell.exec("ffmpeg -v error -y -i /in.y4m -c:v copy -f rawvideo /copy.raw");
        assert.equal(copy.exitCode, 0, copy.stderr);
        assert.equal(copy.stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copy.raw")), Buffer.concat(payloads));

        const decode = await shell.exec("ffmpeg -v error -y -i /in.y4m -fps_mode passthrough -pix_fmt rgba -f rawvideo /decoded.raw");
        assert.equal(decode.exitCode, 0, decode.stderr);
        assert.equal(decode.stderr, "");
        const rgba = await readFuseFile(fs, "/decoded.raw");
        assert.equal(rgba.length, 2 * 4 * 2 * 4);
        for (let frame = 0; frame < 2; frame++) {
          for (let pixel = 0; pixel < 8; pixel++) {
            const offset = (frame * 8 + pixel) * 4;
            const expected = (pixel + frame) % 2 ? 255 : 0;
            // Swscale's subsampled conversion can round white down by two levels.
            for (const channel of rgba.subarray(offset, offset + 3)) {
              assert.ok(Math.abs(channel - expected) <= 2, `frame ${frame}, pixel ${pixel}: ${channel}`);
            }
            assert.equal(rgba[offset + 3], 255);
          }
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.y4m")), input);
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
