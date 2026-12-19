import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// Four 4x4 frames with distinct adjacent chroma, including channel wraparound.
const rgb = Buffer.from(Array.from({ length: 192 }, (_, i) =>
  (17 + 41 * Math.floor(i / 48) + 19 * Math.floor(i % 48 / 12) + 11 * Math.floor(i % 12 / 3) + 67 * (i % 3)) % 256));
const gbr = Buffer.from(Array.from({ length: 192 }, (_, i) =>
  rgb[Math.floor(i / 48) * 48 + (i % 16) * 3 + [1, 2, 0][Math.floor(i % 48 / 16)]!]!));
// Recorded upstream FFmpeg bytes, independently modeled at n7 fixed-point precision.
const fullRgb = "2f72b54588cb5598db6baef181c40797da1da7ea2dbd0043";
const fullGbr = "728898aeb5cbdbf12f45556bc4daea00071d2d438197a7bd";
const defaultRgb = "2f72b54588cb5598db6baef172b57897da1da7ea2d723500";
const fps = "fps=fps=2:round=near:eof_action=round";
const scale = "scale=2:2:flags=neighbor+full_chroma_inp+full_chroma_int";

for (const format of ["rgb24", "gbrp", "rgb24-planar"]) {
  for (const order of ["scale-fps", "fps-scale"]) {
    test(`bundled full-chroma scale preserves ${format} pixels and ${order} timing`, async () => {
      const planar = format === "gbrp";
      const pixelFormat = planar ? "gbrp" : "rgb24";
      const input = planar ? gbr : rgb;
      const scaler = format === "rgb24-planar" ? `format=gbrp,${scale},format=rgb24` : scale;
      const filter = order === "scale-fps" ? `${scaler},${fps}` : `${fps},${scaler}`;
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        for (const outputFormat of ["rawvideo", "framecrc"]) {
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat,
              "-video_size", "4x4", "-framerate", "4", "-i", "/in", "-vf", filter,
              "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", outputFormat, "/out"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          const output = Buffer.from(await readFuseFile(fs, "/out"));
          if (outputFormat === "rawvideo") {
            assert.equal(output.toString("hex"), planar ? fullGbr : fullRgb);
          } else {
            const lines = output.toString().trim().split("\n");
            assert.ok(lines.includes("#tb 0: 1/2"));
            assert.ok(lines.includes("#dimensions 0: 2x2"));
            assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())), [
              ["0", "0", "0", "1", "12", planar ? "0x2eea06c0" : "0x265606c0"],
              ["0", "1", "1", "1", "12", planar ? "0x24e60598" : "0x27520598"]
            ]);
          }
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally { await fs.destroy(); }
    });
  }
}

for (const [flags, expected] of [
  ["neighbor", defaultRgb],
  ["neighbor+full_chroma_int", defaultRgb],
  ["neighbor+full_chroma_inp", fullRgb],
  ["full_chroma_int+neighbor+full_chroma_inp", fullRgb]
]) {
  test(`shell scale applies chroma flags ${flags}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", rgb);
      const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format rgb24 -video_size 4x4 -framerate 4 -i /in -vf scale=2:2:flags=${flags},${fps} -fps_mode passthrough -pix_fmt rgb24 -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected);
    } finally { await fs.destroy(); }
  });
}
