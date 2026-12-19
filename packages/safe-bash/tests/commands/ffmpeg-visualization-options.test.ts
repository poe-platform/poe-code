import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "./helpers.js";

test("bundled ffmpeg accepts options for each RGB visualization filter", async () => {
  const fs = await fixture({ "keep.png": "keep" });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands());
  try {
    const input = "ffmpeg -v error -f lavfi -i color=red:s=640x480:d=0.04";
    const result = await shell.exec(`${input} -vf 'pixscope=x=0.25:y=0.25:w=9:h=8,oscilloscope=c=1:g=0:st=0,vectorscope=m=color3,waveform=m=row:c=7:d=parade,ciescope=s=256:fill=0' scopes.png`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const image = Buffer.from(await readFuseFile(fs, "/work/scopes.png"));
    assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(image.readUInt32BE(16), 256);
    assert.equal(image.readUInt32BE(20), 256);
    const invalid = await shell.exec(`${input} -y -vf waveform=c=0 keep.png`);
    assert.notEqual(invalid.exitCode, 0, invalid.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/keep.png")), "keep");
  } finally {
    await shell.dispose();
  }
});
