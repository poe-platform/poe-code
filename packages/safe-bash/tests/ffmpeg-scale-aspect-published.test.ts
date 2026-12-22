import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 framecrc results for two 12x8 Y4M frames at 4 fps.
// Each frame has constant Y/U/V planes: 50/80/140, then 121/85/150.
for (const [format, chroma, chromaBytes, identityCrc, scaledCrc] of [
  ["yuv420p", "420jpeg", 24, ["0xc7a82760", "0xee624368"], ["0x93213480", "0x98df59e0"]],
  ["yuv422p", "422", 48, ["0x58ff3c00", "0xd3185970"], ["0xc9c25000", "0x47067740"]]
] as const) {
  for (const sar of ["1:1", "4:3"]) {
    for (const dimensions of ["iw*sar:ih", "ih*dar:ih", "ih*a:ih"]) {
      test(`bundled ffmpeg evaluates scale=${dimensions} for ${format} SAR ${sar}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.concat([
          Buffer.from(`YUV4MPEG2 W12 H8 F4:1 Ip A${sar} C${chroma}\n`),
          ...[[50, 80, 140], [121, 85, 150]].flatMap(([y, u, v]) => [
            Buffer.from("FRAME\n"), Buffer.alloc(96, y), Buffer.alloc(chromaBytes, u), Buffer.alloc(chromaBytes, v)
          ])
        ]);
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        let reserved = 0;
        let checks = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "yuv4mpegpipe", "-i", "/in",
            "-vf", `scale=${dimensions}:flags=neighbor:force_original_aspect_ratio=disable:force_divisible_by=1`,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "framecrc", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const enlarged = sar === "4:3" && dimensions !== "ih*a:ih";
        const width = enlarged ? 16 : 12;
        const packetBytes = width * 8 * (format === "yuv420p" ? 1.5 : 2);
        const rows = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
        assert.deepEqual(rows.slice(0, 5), ["#tb 0: 1/4", "#media_type 0: video", "#codec_id 0: rawvideo",
          `#dimensions 0: ${width}x8`, `#sar 0: ${sar === "4:3" && !enlarged ? "4/3" : "1/1"}`]);
        assert.deepEqual(rows.slice(5).map(row => row.split(",").map(field => field.trim())),
          (enlarged ? scaledCrc : identityCrc).map((crc, n) => ["0", String(n), String(n), "1", String(packetBytes), crc]));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1);
        assert.equal(reserved, 0);
      });
    }
  }
}
