import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 WASM-verified model: v[i] = (i * 131 + 1) % 1024.
// Limited-range planar conversion stores v at 10 bits and v << 6 at 16 bits.
// Prefixes cover two frames of each geometry, with distinct Y, U and V samples.
const planes = [
  [10, Buffer.from("0100840007018a010d0290021303960319009c001f01a2012502a8022b03ae033100b4003701ba013d02c0024303c6034900cc004f01d2015502d8025b03de036100e4006701ea016d02f0027303f6037900fc007f010202850208038b030e009100140197011a029d022003a3032600a9002c01af013202b5023803bb033e00c1004401c7014a02cd025003d3035600d9005c01df016202e5026803eb036e00f1007401f7017a02fd0280030300860009018c01", "hex")],
  [16, Buffer.from("40000021c0418062408300a4c0c480e540060027c0478068408900aac0ca80eb400c002dc04d806e408f00b0c0d080f140120033c0538074409500b6c0d680f740180039c059807a409b00bcc0dc80fd401e003fc05f808040a100c2c0e2800340240045c065808640a700c8c0e88009402a004bc06b808c40ad00cec0ee800f40300051c071809240b300d4c0f4801540360057c077809840b900dac0fa801b403c005dc07d809e40bf00e0c000802140420063", "hex")]
] as const;

for (const subsampling of [420, 444]) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    const chroma = subsampling === 420 ? Math.ceil(width / 2) * Math.ceil(height / 2) : width * height;
    const byteLength = (width * height + 2 * chroma) * 2 * 2;
    for (const [sourceDepth, source] of planes) {
      for (const [targetDepth, target] of planes) {
        const inputFormat = `yuv${subsampling}p${sourceDepth}le`;
        const outputFormat = `yuv${subsampling}p${targetDepth}le`;
        test(`bundled rawvideo preserves two ${width}x${height} frames from ${inputFormat} to ${outputFormat}`, async () => {
          const fs = createMemoryFuseFileSystem();
          const input = source.subarray(0, byteLength);
          let stderr = "";
          try {
            await writeFuseFile(fs, "/in", input);
            const result = await createFfmpegCommand().execute({
              command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", inputFormat,
                "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", "null",
                "-fps_mode", "passthrough", "-pix_fmt", outputFormat, "-c:v", "rawvideo", "-f", "rawvideo", "/out"],
              fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
              stdin: (async function* () {})(), stdout: { async write() {} },
              stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
            });
            assert.equal(result.exitCode, 0, stderr);
            assert.equal(stderr, "");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), target.subarray(0, byteLength));
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
          } finally {
            await fs.destroy();
          }
        });
      }
    }
  }
}
