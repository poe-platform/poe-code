import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffmpeg drops packets with a negative noise interval", async () => {
  const input = "1\n00:00:01,000 --> 00:00:02,000\nA\n\n2\n00:00:03,000 --> 00:00:04,000\nB\n\n";
  const expected = "1\n00:00:03,000 --> 00:00:04,000\nB\n\n";
  const fs = await fixture({ "input.srt": input });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands());
  try {
    const dropped = await shell.exec("ffmpeg -v error -i input.srt -c:s copy -bsf:s noise=drop=-2 output.srt");
    assert.equal(dropped.exitCode, 0, dropped.stderr);
    assert.equal(dropped.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output.srt")), expected);
    const kept = await shell.exec("ffmpeg -v error -i input.srt -c:s copy -bsf:s noise=drop=0 -f srt pipe:1");
    assert.equal(kept.exitCode, 0, kept.stderr);
    assert.equal(kept.stdout, input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input.srt")), input);
  } finally { await shell.dispose(); }
});
