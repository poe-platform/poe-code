import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const values = [
  0.5000000149011612, 0.5000000447034836, -0.5000000149011612,
  -0.5000000447034836, 0.1250000037252903, -0.2500000074505806,
  9.094947017729282e-13
];

for (const packetSize of [3, 7]) for (const format of ["dbl", "flt"]) {
  test(`bundled FFmpeg concat preserves ${format} samples with packet size ${packetSize}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(values.length * 8);
    values.forEach((value, index) => input.writeDoubleLE(value, index * 8));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand({ limits: {
      maxInputBytes: 4096, maxOutputBytes: 4096, timeoutMs: 5000
    } }).execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-filter_complex", `[0:a]asetnsamples=n=${packetSize}:p=0,asplit=2[a][b];` +
          `[a]aformat=sample_fmts=${format}:channel_layouts=mono[x];` +
          `[b]aformat=sample_fmts=${format}:channel_layouts=mono[y];[x][y]concat=n=2:v=0:a=1[o]`,
        "-map", "[o]", "-f", "f64le", "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const expected = Buffer.alloc(input.length * 2);
    [...values, ...values].forEach((value, index) =>
      expected.writeDoubleLE(format === "flt" ? Math.fround(value) : value, index * 8)
    );
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
