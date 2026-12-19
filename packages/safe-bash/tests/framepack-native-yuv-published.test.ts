import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const format of ["yuv444p", "yuv420p"]) {
  for (const layout of ["sbs", "tab"]) {
    it(`bundled framepack=${layout} preserves every ${format} sample and timestamp`, async () => {
      const planes = [0, 1, 2].map(plane => ({
        width: format === "yuv444p" || plane === 0 ? 8 : 4,
        height: format === "yuv444p" || plane === 0 ? 6 : 3
      }));
      const views = [0, 1].map(view => Array.from({ length: 4 }, (_, frame) =>
        planes.map(({ width, height }, plane) => Buffer.from(
          Array.from({ length: width * height }, (_, sample) =>
            (3 + view * 103 + frame * 29 + plane * 67 + sample * 17) % 256)))));
      // FFmpeg copies each native plane, including bytes outside limited YUV range.
      const expected = views[0]!.map((left, frame) => Buffer.concat(planes.map(({ width, height }, plane) => {
        const right = views[1]![frame]![plane]!;
        if (layout === "tab") return Buffer.concat([left[plane]!, right]);
        return Buffer.concat(Array.from({ length: height }, (_, row) => Buffer.concat([
          left[plane]!.subarray(row * width, (row + 1) * width),
          right.subarray(row * width, (row + 1) * width)
        ])));
      })));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/left", Buffer.concat(views[0]!.flat()));
        await writeFuseFile(fs, "/right", Buffer.concat(views[1]!.flat()));
        let diagnostic = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs,
          args: ["-v", "error", "-y", ...["/left", "/right"].flatMap(path => [
            "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6", "-framerate", "4", "-i", path
          ]), "-filter_complex", `[0:v][1:v]framepack=format=${layout}[v]`, "-map", "[v]",
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "framehash", "/out"],
          cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
        assert.equal(diagnostic, "");
        const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/4"));
        assert.ok(lines.includes(`#dimensions 0: ${layout === "sbs" ? "16x6" : "8x12"}`));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
          expected.map((frame, index) => ["0", String(index), String(index), "1", String(frame.length),
            createHash("sha256").update(frame).digest("hex")]));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/left")), Buffer.concat(views[0]!.flat()));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/right")), Buffer.concat(views[1]!.flat()));
      } finally { await fs.destroy(); }
    });
  }
}
