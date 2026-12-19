import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { fixture, run } from "./commands/helpers.js";

const frames = Array.from({ length: 4 }, (_, t) => Buffer.concat([
  Buffer.from(Array.from({ length: 32 * 32 }, (_, i) =>
    20 + (i % 32 * 3 + Math.floor(i / 32) * 5 + t * 19) % 200)),
  Buffer.alloc(16 * 16, 90 + t * 7),
  Buffer.alloc(16 * 16, 150 - t * 5)
]));
const input = Buffer.concat(frames);

for (const format of ["rawvideo", "framemd5"]) {
  test(`bundled select keeps its default expression with an output count (${format})`, async t => {
    const fs = await fixture({ in: input });
    t.after(() => fs.destroy());
    let reference: Buffer | undefined;
    for (const filter of ["select=expr=1", "select=n=1", "select=outputs=1"]) {
      const result = await run("ffmpeg", [
        "-v", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", "32x32",
        "-r", "4", "-i", "in", "-vf", filter, "-pix_fmt", "yuv420p", "-f", format, "pipe:1"
      ], { fs, commands: [createFfmpegCommand()] });
      assert.equal(result.exitCode, 0, `${filter}: ${result.stderr}`);
      assert.equal(result.stderr, "");
      if (reference) assert.deepEqual(result.stdoutBytes, reference, filter);
      else reference = result.stdoutBytes;
      if (format === "rawvideo") assert.deepEqual(result.stdoutBytes, input, filter);
      else {
        assert.ok(result.stdout.includes("#tb 0: 1/4"), result.stdout);
        const rows = result.stdout.split("\n").filter(line => line && !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim()));
        assert.deepEqual(rows, frames.map((frame, i) => [
          "0", String(i), String(i), "1", String(frame.length),
          createHash("md5").update(frame).digest("hex")
        ]), filter);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in")), input);
  });
}
