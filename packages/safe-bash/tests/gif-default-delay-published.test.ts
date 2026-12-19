import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/shell.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { decodeImage } from "../src/image-ast.js";

// Independent GIF89a bytes: a 4x2 canvas, RGB palette, and solid RGB frames
// encoded with LZW clear/index codes. No product encoder constructs the input.
const header = Buffer.from("47494638396104000200810300ff000000ff000000ff000000", "hex");
const images = [
  "2c00000000040002000002070441100441100500",
  "2c00000000040002000002070cc3300cc3300500",
  "2c00000000040002000002071445511445510500"
].map(hex => Buffer.from(hex, "hex"));
const pixels = [
  [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]
].map(rgba => Buffer.from(Array.from({ length: 8 }, () => rgba).flat()));
const hashes = pixels.map(frame => createHash("md5").update(frame).digest("hex"));

for (const { name, delays, pts, durations, options = "", comment = false } of [
  { name: "explicit zero delays", delays: [0, 0, 0], pts: [0, 10, 20], durations: [10, 10, 10] },
  { name: "missing graphic control extensions", delays: [null, null, null], pts: [0, 10, 20], durations: [10, 10, 10], comment: true },
  // Upstream starts recognizing frame boundaries after the first extension.
  // Without any extensions, it decodes the first image as a single packet.
  { name: "no extension blocks", delays: [null, null, null], pts: [0], durations: [10] },
  { name: "mixed zero and short delays", delays: [0, 1, 2], pts: [0, 10, 11], durations: [10, 1, 2] },
  { name: "nonzero delays", delays: [1, 2, 10, 20, 30], pts: [0, 1, 3, 13, 33], durations: [1, 2, 10, 20, 30] },
  ...["-min_delay 1", "-default_delay 35", "-max_gif_delay 15"].map(options => ({
    name: options, delays: [0, 1, 2], pts: [0, 10, 11], durations: [10, 1, 2], options, comment: false
  }))
]) {
  test(`published GIF commands preserve native timing and pixels for ${name}`, async () => {
    const input = Buffer.concat([
      header,
      ...(comment ? [Buffer.from([0x21, 0xfe, 1, 0x61, 0])] : []),
      ...delays.flatMap((delay, index) => [
        ...(delay === null ? [] : [Buffer.from([0x21, 0xf9, 4, 4, delay, 0, 3, 0])]),
        images[index % images.length]!
      ]),
      Buffer.from([0x3b])
    ]);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in.gif", input);
      const probe = await shell.exec("ffprobe -v error -count_frames -show_entries stream=width,height,time_base,nb_read_frames:frame=pts,pts_time,duration,duration_time,width,height -of json /in.gif");
      assert.equal(probe.exitCode, 0, probe.stderr);
      assert.equal(probe.stderr, "");
      const report = JSON.parse(probe.stdout);
      assert.deepEqual(report.streams, [{ width: 4, height: 2, time_base: "1/100", nb_read_frames: String(pts.length) }]);
      assert.deepEqual(report.frames, pts.map((pts, index) => ({
        pts, pts_time: (pts / 100).toFixed(6), duration: durations[index],
        duration_time: (durations[index]! / 100).toFixed(6), width: 4, height: 2
      })));

      const checksum = await shell.exec(`ffmpeg -v error ${options} -i /in.gif -enc_time_base 1:100 -fps_mode passthrough -pix_fmt rgba -f framemd5 -`);
      assert.equal(checksum.exitCode, 0, checksum.stderr);
      assert.equal(checksum.stderr, "");
      const lines = checksum.stdout.trim().split("\n");
      assert.ok(lines.includes("#tb 0: 1/100"));
      assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim())),
        pts.map((pts, index) => ["0", String(pts), String(pts), String(durations[index]), "32", hashes[index % hashes.length]]));

      // The media fallback must not change the image API's stored GIF delays.
      const image = decodeImage(input, { animated: true });
      assert.deepEqual(image.delay, delays.map(delay => (delay ?? 0) * 10));
      assert.deepEqual(Buffer.from(image.data), Buffer.concat(delays.map((_, index) => pixels[index % pixels.length]!)));
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
