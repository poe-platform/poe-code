import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 5.1.4 and 7: the exclusive recording limit uses rounded encoder PTS.
const frames = [
  "031425364758697a8b9cadbe", "2031425364758697a8b9cadb",
  "3d4e5f708192a3b4c5d6e7f8", "5a6b7c8d9eafc0d1e2f30415",
  "778899aabbccddeeff102132"
];
const input = Buffer.concat([
  Buffer.from("YUV4MPEG2 W4 H2 F5:2 Ip A1:1 C420jpeg XCOLORRANGE=LIMITED\n"),
  ...frames.flatMap(frame => [Buffer.from("FRAME\n"), Buffer.from(frame, "hex")])
]);

for (const [seek, limit, indices, pts, timeBase = "2/5", ticks = 1, filter = "showinfo"] of [
  ["0.6", ["-t", "0.8"], [2], [1]],
  ["0.6", ["-to", "1.4"], [2], [1]],
  ["0.6", [], [2, 3, 4], [1, 2, 3]],
  ["0.6", ["-t", "0.800001"], [2, 3], [1, 2]],
  ["0.6", ["-t", "0.8", "-enc_time_base", "1:10"], [2, 3], [2, 6], "1/10", 4],
  ["0.6", ["-t", "0.8"], [2], [1], "2/5", 1, ""],
  ["0.4", ["-t", "0.8"], [1, 2], [0, 1]]
] as const) {
  for (const format of ["framecrc", "rawvideo"]) {
    it(`${format} applies recording time after encoder rounding: -ss ${seek} ${limit.join(" ")} ${filter}`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "info", "-f", "yuv4mpegpipe", "-i", "/in", "-ss", seek,
          ...limit, ...(filter ? ["-vf", filter] : []), "-fps_mode", "passthrough", "-pix_fmt", "yuv420p",
          "-bitexact", "-f", format, "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      if (format === "rawvideo") {
        assert.deepEqual(volume.readFileSync("/out"), Buffer.from(indices.map(index => frames[index]).join(""), "hex"));
      } else {
        const output = volume.readFileSync("/out", "utf8") as string;
        assert.ok(output.includes(`#tb 0: ${timeBase}\n`), output);
        const rows = output.trim().split("\n").filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim()));
        const checksums = ["0x13e80486", "0x1cbe05e2", "0x2594073e", "0x2b6a069a", "0x314006f6"];
        assert.equal(rows.length, indices.length, output);
        assert.deepEqual(rows.map(row => row.slice(0, 5)), pts.map(pts => ["0", String(pts), String(pts), String(ticks), "12"]));
        for (const [index, source] of indices.entries()) {
          assert.equal(rows[index]![5], checksums[source]);
        }
      }
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}
