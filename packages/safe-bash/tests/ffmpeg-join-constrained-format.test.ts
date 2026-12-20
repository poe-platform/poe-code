import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 recorded output, scaled by 131072. Integer join conversion
// (including narrowing and saturation) happens before downstream double volume.
for (const [formats, joined, double] of [
  [["s16p", "s32p", "dblp"],
    [6, 10, 22, -4, -8, -14, 2, 2, 6, -32768, -65536, -65536,
      32768, 65534, 65534, 16384, 32768, 65534, -8192, -16384, -32768,
      4096, 8192, 16384, -4, -10, -20, -4, -6, -12, 4, 10, 20, 4, 6, 12, 0, 2, 4],
    [6, 11, 22, -4, -7, -14, 2, 3, 6, -32768, -65536, -131072,
      32768, 65535.99996948242, 131072, 16384, 32768, 65536, -8192, -16384, -32768,
      4096, 8192, 16384, -4, -10, -20, -4, -6, -12, 4, 10, 20, 4, 6, 12, 0, 2, 4]],
  [["s32p", "dblp", "s16p"],
    [5.5, 11, 22, -3.5, -7, -14, 1.5, 3, 6, -32768, -65536, -65536,
      32768, 65535.99996948242, 65534, 16384, 32768, 65534, -8192, -16384, -32768,
      4096, 8192, 16384, -5, -10, -20, -3, -6, -12, 5, 10, 20, 3, 6, 12, 1, 2, 4],
    [5.5, 11, 22, -3.5, -7, -14, 1.5, 3, 6, -32768, -65536, -65536,
      32768, 65536, 65534, 16384, 32768, 65534, -8192, -16384, -32768,
      4096, 8192, 16384, -5, -10, -20, -3, -6, -12, 5, 10, 20, 3, 6, 12, 1, 2, 4]]
] as const) {
  for (const explicitDouble of [false, true]) {
    test(`bundled ffmpeg join preserves ${formats[0]} constraints (explicit double=${explicitDouble})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const samples = [2, 6, 10, -6, -10, 8192, -16384, 32768, 65536, -65536, 3, -7, 11];
      const input = Buffer.alloc(samples.length * 8);
      samples.forEach((value, index) => input.writeDoubleLE(value / 131072, index * 8));
      await writeFuseFile(fs, "/in", input);
      const branches = formats.map((format, index) =>
        `[${["a", "b", "c"][index]}]volume=${2 ** index}:precision=double,aformat=sample_fmts=${format}` +
        `${explicitDouble ? ",aformat=sample_fmts=dblp" : ""}[x${index}]`).join(";");
      const graph = `[0:a]asetnsamples=n=3:p=0,asplit=3[a][b][c];${branches};` +
        "[x0][x1][x2]join=inputs=3:channel_layout=3.0:map=0.0-FL|1.0-FR|2.0-FC," +
        "volume=0.5:precision=double,areverse[o]";
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-filter_complex", graph, "-map", "[o]", "-f", "f64le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const values = explicitDouble ? double : joined;
      const expected = Buffer.alloc(values.length * 8);
      values.forEach((value, index) => expected.writeDoubleLE(value / 131072, index * 8));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    });
  }
}
