import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from(
  "437dc10f67c935ab2bb549e78f41fdc3936d513f3739455b7ba5d9175fb10d73e35de16f07a9550bcb9569472f211d23", "hex"
);

// FFmpeg 5.1.4 reference: swap each packed RGB row or each native Y/U/V plane row.
for (const [format, swapped] of [
  ["rgb24", "35ab2bb549e7437dc10f67c9513f3739455b8f41fdc3936d0d73e35de16f7ba5d9175fb169472f211d2307a9550bcb95"],
  ["yuv444p", "c10f437d35ab67c949e72bb5fdc38f41513f936d455b3739d9177ba50d735fb1e16fe35d550b07a96947cb951d232f21"]
] as const) {
  for (const complex of [false, true]) {
    test(`bundled ffmpeg stereo3d repacks ${format} side-by-side (complex=${complex})`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        for (const [layout, expected] of [["sbsr", swapped], ["sbsl", input.toString("hex")]]) {
          const filter = `stereo3d=in=sbsl:out=${layout}`;
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", "4x4", "-framerate", "1", "-i", "/in",
              ...(complex ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
              "-pix_fmt", format, "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, `${filter}: ${stderr}`);
          const output = Buffer.from(await readFuseFile(fs, "/out"));
          assert.equal(output.length, 4 * 4 * 3, filter);
          assert.equal(output.toString("hex"), expected, filter);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
