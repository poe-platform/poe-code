import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 recordings agree with AVStereo3DType in FFmpeg 7.0.2.
// Check two output frames so this covers format selection independently of EOF.
const cases = [
  [1, "sbs", "16x6", [
    "da28d08d114066c452e48d7b0a7ec377bf43f9bdaff3412d3c85938ee99290f2",
    "b7b6d822ce71ad7a6b82d712381614857fd7b5d161d0a4a0f1fb7a4af858181e"
  ]],
  [2, "tab", "8x12", [
    "3fc2dfdf7eae8e1ddb01d55eaa6f73f38b4ebf72625bfbf8f19f18af4a83705f",
    "88b263ccb7a445d3a41d800cbf267308c34f841e7965a75173d18d2e7e600ec5"
  ]],
  [3, "frameseq", "8x6", [
    "74f28346f3f7e4fb21f22a1c158b82c363d7c162dbc4ccfda3b8146652742f76",
    "3260b6900b817a4eb805faf5e5222d7318bf9300ee36593d660c740d46c433ef"
  ]],
  [6, "lines", "8x12", [
    "da28d08d114066c452e48d7b0a7ec377bf43f9bdaff3412d3c85938ee99290f2",
    "b7b6d822ce71ad7a6b82d712381614857fd7b5d161d0a4a0f1fb7a4af858181e"
  ]],
  [7, "columns", "16x6", [
    "091274b298e9752cebda1a39c2f4cc0b97167f36afdb3698b9f581baaccaa634",
    "c3bece6ac73a58ddf0888958b429c1488446dc237e4704971182138e33ab7a13"
  ]],
  [4, "checkerboard", "", []],
  [5, "quincunx", "", []]
] as const;

for (const [value, name, dimensions, hashes] of cases) {
  for (const option of [String(value), `format=${value}`, ...(hashes.length ? [`format=${name}`] : [])]) {
    it(`bundled framepack=${option} follows the native format enum`, async () => {
      const fs = createMemoryFuseFileSystem();
      let diagnostic = "";
      try {
        for (const [side, path] of ["/left", "/right"].entries()) {
          await writeFuseFile(fs, path, Buffer.concat(Array.from({ length: 4 }, (_, frame) =>
            Buffer.from(Array.from({ length: 144 }, (_, sample) =>
              (side * 103 + frame * 29 + Math.floor(sample / 48) * 67 + sample % 48 * 17 + 3) % 256))
          )));
        }
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y",
            ...["/left", "/right"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "yuv444p",
              "-video_size", "8x6", "-framerate", "4", "-i", path]),
            "-filter_complex", `[0:v][1:v]framepack=${option}[v]`, "-map", "[v]",
            "-frames:v", "2", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "framehash", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
        });
        if (!hashes.length) {
          assert.notEqual(result.exitCode, 0);
          assert.ok(diagnostic.includes("Unknown packing mode"), diagnostic);
          return;
        }
        assert.equal(result.exitCode, 0, diagnostic);
        assert.equal(diagnostic, "");
        const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
        assert.ok(lines.includes(`#dimensions 0: ${dimensions}`));
        assert.ok(lines.includes(`#tb 0: 1/${value === 3 ? 8 : 4}`));
        assert.deepEqual(lines.filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim())),
        hashes.map((hash, frame) => ["0", String(frame), String(frame), "1", value === 3 ? "144" : "288", hash]));
      } finally {
        await fs.destroy();
      }
    });
  }
}
