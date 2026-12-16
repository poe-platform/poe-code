import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffmpeg keeps raw video and encodes tuned H.264 with the requested chroma", async () => {
  const input = new Uint8Array(384).fill(100);
  const fs = await fixture({ "input.raw": input });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands());
  try {
    const source = "ffmpeg -v error -f rawvideo -pixel_format yuv420p -video_size 16x16 -i input.raw";
    const raw = await shell.exec(`${source} -c:v rawvideo -b:v 100k -f rawvideo output.raw`);
    assert.equal(raw.exitCode, 0, raw.stderr);
    assert.deepEqual(await readFuseFile(fs, "/work/output.raw"), input);
    const encoded = await shell.exec(`${source} -c:v libx264 -preset fast -tune film -pix_fmt yuv444p output.mp4`);
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const probe = await shell.exec("ffprobe -v error -show_entries stream=codec_name,pix_fmt -of json output.mp4");
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout).streams, [{ codec_name: "h264", pix_fmt: "yuv444p" }]);
    assert.deepEqual(await readFuseFile(fs, "/work/input.raw"), input);
  } finally { await shell.dispose(); }
});
