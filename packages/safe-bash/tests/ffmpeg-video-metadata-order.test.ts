import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from(
  "111111111111111111111111111111113c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c67676767676767676767676767676767"
  + "050c131a101820281b242d312630353f0814202c192633402a38464f3b4a54630b1c2d3e22344658394c5f6d50647387", "hex");

// Recorded FFmpeg 7.0.2: deletion fills the first key's slot with the last key;
// modification then appends the replacement. Pixels and timestamps stay intact.
for (const format of ["gbrp", "yuv444p"]) {
  for (const [mode, edit, planes] of [
    ["unchanged", "", [0, 1, 2]],
    ["delete", "metadata=delete:key=lavfi.bitplanenoise.0.1,", [2, 1]],
    ["modify", "metadata=modify:key=lavfi.bitplanenoise.0.1:value=1,"
      + "metadata=select:key=lavfi.bitplanenoise.0.1:value=0.5:function=greater,", [2, 1, 0]]
  ] as const) {
    it(`bundled ffmpeg prints ${format} video metadata in native order after ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        const errors: Uint8Array[] = [];
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "4", "-i", "/in", "-vf",
            `bitplanenoise=bitplane=1:filter=0,${edit}metadata=print:file=/tags`,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        const expected = [["0.000000", "0.000000", "0.000000"], ["0.750000", "0.875000", "0.750000"]]
          .map((values, n) => `frame:${String(n).padEnd(4)} pts:${String(n).padEnd(7)} pts_time:${n / 4}\n`
            + planes.map(plane => `lavfi.bitplanenoise.${plane}.1=${mode === "modify" && plane === 0 ? "1" : values[plane]}\n`).join(""))
          .join("");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), expected);
      } finally {
        await fs.destroy();
      }
    });
  }
}
