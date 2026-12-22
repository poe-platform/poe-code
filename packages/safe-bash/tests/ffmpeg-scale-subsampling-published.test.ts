import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// Recorded FFmpeg 7.0.2 dimensions for 12x8 Y4M inputs. Sample aspect
// does not change hsub/vsub: 4:2:0 uses 2x2 and 4:2:2 uses 2x1.
for (const [chroma, pixelFormat, chromaSamples, dimensions] of [
  ["420jpeg", "yuv420p", 24, "14x10"],
  ["422", "yuv422p", 48, "14x9"]
] as const) {
  for (const sar of ["1:1", "4:3"]) {
    test(`bundled scale uses input subsampling for ${pixelFormat} with SAR ${sar}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.concat([
        Buffer.from(`YUV4MPEG2 W12 H8 F4:1 Ip A${sar} C${chroma}\n`),
        ...[[50, 80, 140], [121, 85, 150]].flatMap(([y, u, v]) => [
          Buffer.from("FRAME\n"), Buffer.alloc(96, y),
          Buffer.alloc(chromaSamples, u), Buffer.alloc(chromaSamples, v)
        ])
      ]);
      const args = ["-v", "error", "-f", "yuv4mpegpipe", "-i", "/in", "-vf",
        "scale=iw+hsub:ih+vsub:flags=neighbor:force_original_aspect_ratio=disable:force_divisible_by=1",
        "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-bitexact", "-f", "framecrc", "/out"];
      let stdout = "", stderr = "", reserved = 0, peak = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stdout, "");
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out")).toString();
        assert.ok(output.split("\n").includes(`#dimensions 0: ${dimensions}`), output);
        assert.equal(output.split("\n").filter(line => line.startsWith("0,")).length, 2);
        assert.ok(peak > 0, "scaling reserves caller memory");
        assert.equal(reserved, 0, "scaling releases caller memory");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);

        if (pixelFormat === "yuv422p" && sar === "4:3") {
          const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
          try {
            const result = await shell.exec(`ffmpeg -y ${args.join(" ")}`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), output);
          } finally { await shell.dispose(); }
        }
      } finally { await fs.destroy(); }
    });
  }
}
