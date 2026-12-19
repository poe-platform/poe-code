import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 WASM recordings, qualified against n7.0.2 vf_datascope.c
// (SHA-256 05bd31d77be755b87ba3fd707a855d8557781adf0e4a2ea057cc82a4c0492089).
// The sampling, trace, scope, configuration and frame functions are byte-identical.
for (const [inputFormat, filter, outputFormat, hash] of [
  ["yuv444p", "oscilloscope", "yuv444p", "a0bd67eaf0d8086dc33fc31f8f473bc2d30344401c1b6999227dede5532afb01"],
  ["yuv444p", "oscilloscope=g=0:st=0:sc=0", "yuv444p", "8cbdeb315c5e9c1a93a16117fe9a585512ffc1c6b37a3b458fd85a5687913314"],
  ["yuv444p", "oscilloscope", "rgb24", "dd3db5520f5be447c5db1af58f30edfbf0edc6372c301427ff25f56af37d6405"],
  ["yuv444p", "oscilloscope=g=0:st=0:sc=0", "rgb24", "649ec160c2b417527b4c3c4e32a4d2c7729ea2062bda2ae3c5f4fc72249e19fc"],
  ["rgb24", "oscilloscope", "rgb24", "174049c5992c38c57b00a1e6ae44395f2f4f11c6667a4ecd2d1048275c89399e"],
  ["rgb24", "oscilloscope=g=0:st=0:sc=0", "rgb24", "26b1db0993778dfee3f193d90a05d85f4b426856a8c1916d4d664a6d9a08ef52"],
  ["yuv444p", "null", "yuv444p", "ef042228811993399709334cb554a4bc239d4638031550133057434195490d10"]
] as const) it(`bundled oscilloscope renders ${inputFormat} ${filter} to ${outputFormat} without changing component semantics`, async () => {
  const width = 128, height = 96;
  const input = Buffer.alloc(width * height * 3);
  for (let c = 0; c < 3; c++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = inputFormat === "yuv444p" ? (c * height + y) * width + x : (y * width + x) * 3 + c;
    input[offset] = (x * 7 + y * 11 + c * 71) % 256;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    const errors: Uint8Array[] = [];
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", inputFormat, "-video_size", `${width}x${height}`,
        "-framerate", "4", "-i", "/in", "-vf", filter, "-frames:v", "1", "-fps_mode", "passthrough",
        "-pix_fmt", outputFormat, "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    if (outputFormat === "yuv444p") assert.deepEqual(output.subarray(0, width), input.subarray(0, width));
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally { await fs.destroy(); }
});
