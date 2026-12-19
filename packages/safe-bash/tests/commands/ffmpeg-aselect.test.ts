import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

test("bundled ffmpeg routes alternating audio frames to separate aselect pads", async t => {
  const input = Buffer.from("01000200030004000500060007000800", "hex");
  const fs = await fixture({ "in.raw": input });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "in.raw",
    "-filter_complex", "[0:a]asetnsamples=n=2:p=0,aselect=outputs=2:expr='1+mod(n,2)'[a][b]",
    "-map", "[a]", "-f", "s16le", "a.raw", "-map", "[b]", "-f", "s16le", "b.raw"],
  { fs, commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/a.raw")), Buffer.from("0100020005000600", "hex"));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/b.raw")), Buffer.from("0300040007000800", "hex"));
});
