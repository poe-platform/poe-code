import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from(
  "437dc10f67c935ab2bb549e78f41fdc3936d513f3739455b7ba5d9175fb10d73e35de16f07a9550bcb9569472f211d23", "hex"
);

// Exact halves of the 4x4 input: packed RGB rows or each native Y/U/V plane.
for (const [format, first, second] of [
  ["rgb24", "437dc10f67c98f41fdc3936d7ba5d9175fb107a9550bcb95", "35ab2bb549e7513f3739455b0d73e35de16f69472f211d23"],
  ["yuv444p", "437d67c92bb58f41936d37397ba55fb1e35d07a9cb952f21", "c10f35ab49e7fdc3513f455bd9170d73e16f550b69471d23"]
] as const) {
  for (const complex of [false, true]) {
    test(`bundled ffmpeg stereo3d selects either ${format} eye (complex=${complex})`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        for (const [layout, eye, expected] of [
          ["sbsr", "ml", second], ["sbsr", "mr", first],
          ["sbsl", "ml", first], ["sbsl", "mr", second]
        ]) {
          const filter = `stereo3d=in=${layout}:out=${eye}`;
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
          assert.equal(output.length, 2 * 4 * 3, filter);
          assert.equal(output.toString("hex"), expected, filter);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
