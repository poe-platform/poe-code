import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// FFmpeg 5.1.4 libx264 -qp 0 reference: two 32x16 frames at 2 fps.
// Gray expands limited-range Y=[48,88]/[96,136] to [37,84]/[93,140].
const input = readFileSync(new URL("./fixtures/ffmpeg-gray-encode.mp4", import.meta.url));

for (const format of ["gray", "gray8", "yuv420p"]) {
  for (const filter of ["null", "hflip", "vflip"]) {
    for (const preset of ["medium", "ultrafast"]) {
      test(`bundled libx264 preserves ${format} range (${filter}, ${preset})`, async () => {
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs }).use(ffmpegCommands());
        try {
          await writeFuseFile(fs, "/in.mp4", input);
          const encoded = await shell.exec(`ffmpeg -v error -i /in.mp4 -vf ${filter} -c:v libx264 -pix_fmt ${format} -preset ${preset} -qp 0 /out.mp4`);
          assert.equal(encoded.exitCode, 0, encoded.stderr);
          // Do not force a pixel format: that would hide an incorrect native range.
          const decoded = await shell.exec("ffmpeg -v info -i /out.mp4 -vf showinfo -f rawvideo /native.raw");
          assert.equal(decoded.exitCode, 0, decoded.stderr);
          const frames = decoded.stderr.split("\n").filter(line => line.includes("Parsed_showinfo") && line.includes("fmt:"));
          assert.equal(frames.length, 2, decoded.stderr);
          for (const frame of frames) {
            assert.ok(frame.includes(`fmt:${format === "yuv420p" ? "yuv420p" : "yuvj420p"}`), frame);
          }
          // Current FFmpeg retains range metadata when only -pix_fmt changes.
          const normalized = await shell.exec("ffmpeg -v error -i /out.mp4 -vf scale=out_range=tv -pix_fmt yuv420p -color_range tv -f rawvideo /normalized.raw");
          assert.equal(normalized.exitCode, 0, normalized.stderr);
          for (const path of ["/native.raw", "/normalized.raw"]) {
            const actual = await readFuseFile(fs, path);
            const expected = new Uint8Array(2 * 768);
            const luma = path === "/native.raw" && format !== "yuv420p"
              ? [[37, 84], [93, 140]] : [[48, 88], [96, 136]];
            for (let frame = 0; frame < 2; frame++) {
              const start = frame * 768;
              for (let y = 0; y < 16; y++) for (let x = 0; x < 32; x++) {
                const sourceX = filter === "hflip" ? 31 - x : x;
                expected[start + y * 32 + x] = luma[frame]![sourceX < 16 ? 0 : 1]!;
              }
              expected.fill(format === "yuv420p" ? 85 : 128, start + 512, start + 640);
              expected.fill(format === "yuv420p" ? 195 : 128, start + 640, start + 768);
            }
            assert.deepEqual(new Uint8Array(actual), expected, path);
          }
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
        } finally {
          await shell.dispose();
          await fs.destroy();
        }
      });
    }
  }
}
