import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffmpeg encodes MP3 with libmp3lame VBR quality", async () => {
  const fs = await fixture({});
  const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands());
  try {
    const result = await shell.exec("ffmpeg -v error -f lavfi -i sine=r=44100:d=0.25:f=440 -c:a libmp3lame -q:a 2 output.mp3");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok((await readFuseFile(fs, "/work/output.mp3")).length > 0);
    const probe = await shell.exec("ffprobe -v error -show_entries stream=codec_name,sample_rate,channels -of json output.mp3");
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout).streams, [{ codec_name: "mp3", sample_rate: "44100", channels: 1 }]);
  } finally { await shell.dispose(); }
});
