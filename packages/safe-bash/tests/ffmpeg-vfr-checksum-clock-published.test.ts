import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Lossless H.264 4:4:4, 4x2, SAR 2:1: PTS 0,100,400 and durations
// 100,300,100 at 1/1000. FFmpeg 7.0.2 negotiates 20/3 fps, not the
// 10 fps suggested by the first duration or the 6 fps average.
const input = readFileSync(new URL("./fixtures/ffmpeg-vfr-h264.mp4", import.meta.url));
const checksums = ["0x0474012c", "0x0ce4030c", "0x155404ec"];
for (const [timeBase, clock, pts, durations] of [
  [undefined, "3/20", [0, 1, 3], [1, 2, 1]],
  ["1:1000", "1/1000", [0, 100, 400], [100, 300, 100]]
] as const) {
  it(`bundled FFmpeg preserves VFR checksum timing with ${timeBase ?? "the negotiated clock"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "info", "-y", "-copyts", "-i", "/in", "-vf",
          "showinfo,extractplanes=y,showinfo", "-vsync", "0", "-c:v", "rawvideo",
          "-pix_fmt", "gray", ...(timeBase ? ["-enc_time_base", timeBase] : []),
          "-f", "framecrc", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
      for (const header of [`#tb 0: ${clock}`, "#dimensions 0: 4x2", "#sar 0: 2/1"]) {
        assert.ok(output.split("\n").includes(header), output);
      }
      assert.deepEqual(output.trim().split("\n").filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim())),
      checksums.map((checksum, i) => ["0", String(pts[i]), String(pts[i]), String(durations[i]), "8", checksum]));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
