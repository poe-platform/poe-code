import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: the 8x8 SATAVG (94.15625) and HUEAVG (153.3125)
// ties round to an even sixth significant digit. Larger frames are non-ties.
for (const [format, width, height, saturation, hue] of [
  ["yuv444p", 8, 8, "94.1562", "163.844"],
  ["yuv420p", 8, 8, "89.3125", "153.312"],
  ["yuv444p", 13, 9, "94.6752", "166.308"],
  ["yuv420p", 13, 9, "94.8857", "168"],
  ["yuv444p", 16, 12, "94.3646", "163.906"],
  ["yuv420p", 16, 12, "94.8958", "170.375"]
] as const) {
  test(`bundled signalstats rounds ${format} ${width}x${height} metadata`, async () => {
    const size = width * height;
    const chroma = format === "yuv444p" ? size : Math.ceil(width / 2) * Math.ceil(height / 2);
    const input = Buffer.concat([
      ...[size, chroma, chroma].map((length, plane) =>
        Buffer.from(Array.from({ length }, (_, i) => (11 + 37 * i + 43 * plane) % 256))),
      ...[[16, 128, 64], [235, 128, 128], [240, 240, 16]].flatMap(values =>
        values.map((value, plane) => Buffer.alloc(plane === 0 ? size : chroma, value)))
    ]);
    for (const key of ["", "SATAVG", "HUEAVG"]) {
      const fs = createMemoryFuseFileSystem();
      let reserved = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf",
            `signalstats=stat=brng,metadata=mode=print${key ? `:key=lavfi.signalstats.${key}` : ""}:file=/out`,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/frames"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const records = Buffer.from(await readFuseFile(fs, "/out")).toString().split("frame:").slice(1);
        assert.equal(records.length, 4);
        for (const [index, record] of records.entries()) {
          const [header, ...lines] = record.trimEnd().split("\n");
          assert.equal(header, `${index}    pts:${index}       pts_time:${index / 4}`);
          const tags = Object.fromEntries(lines.map(line => line.split("=")));
          if (!key || key === "SATAVG") {
            assert.equal(tags["lavfi.signalstats.SATAVG"], [saturation, "64", "0", "158"][index]);
          }
          if (!key || key === "HUEAVG") {
            assert.equal(tags["lavfi.signalstats.HUEAVG"], [hue, "0", "180", "315"][index]);
          }
          assert.equal(Object.keys(tags).length, key ? 1 : 29);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/frames")), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    }
  });
}
