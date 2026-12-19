import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

const red = [255, 0, 0, 255], green = [0, 255, 0, 255];
const blue = [0, 0, 255, 255], black = [0, 0, 0, 255];

for (const { name, flags, background, transparent, patch, restored } of [
  { name: "opaque black background", flags: 8, background: 3, transparent: 3, patch: green, restored: black },
  { name: "declared colored background", flags: 8, background: 1, transparent: 3, patch: green, restored: green },
  { name: "transparent background", flags: 9, background: 3, transparent: 3, patch: green, restored: [255, 255, 255, 0] },
  { name: "transparent frame pixels", flags: 9, background: 3, transparent: 1, patch: red, restored: [255, 255, 255, 0] },
  { name: "retained previous frame", flags: 4, background: 3, transparent: 3, patch: green, restored: green },
  { name: "restore to previous canvas", flags: 12, background: 3, transparent: 3, patch: green, restored: red }
]) {
  test(`bundled ffmpeg decodes GIF disposal with ${name}`, async () => {
    // Independently packed 4x2 GIF: red canvas, green left patch, blue right patch.
    // Global background index 3 is black; delays are 10/20/30 centiseconds.
    const input = Buffer.from("R0lGODlhBAACAIEDAP8AAAD/AAAA/wAAACH5BAQKAAMALAAAAAAEAAIAAAIHBEEQBEEQBQAh+QQIFAADACwAAAAAAgACAAACBAzDMAUAIfkEBB4AAwAsAgAAAAIAAgAAAgQURVEFADs=", "base64");
    input[11] = background;
    input[56] = flags; // Second frame's graphic control extension.
    input[59] = transparent;
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in.gif", input);
      const decoded = await shell.exec("ffmpeg -v error -y -i /in.gif -fps_mode passthrough -pix_fmt rgba -f rawvideo /out.raw");
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.equal(decoded.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), Buffer.from([
        ...Array(8).fill(red).flat(),
        ...[patch, patch, red, red, patch, patch, red, red].flat(),
        ...[restored, restored, blue, blue, restored, restored, blue, blue].flat()
      ]));
      const probe = await shell.exec("ffprobe -v error -show_frames -show_entries frame=pts_time,duration_time -of json /in.gif");
      assert.equal(probe.exitCode, 0, probe.stderr);
      assert.equal(probe.stderr, "");
      assert.deepEqual(JSON.parse(probe.stdout).frames, [
        { pts_time: "0.000000", duration_time: "0.100000" },
        { pts_time: "0.100000", duration_time: "0.200000" },
        { pts_time: "0.300000", duration_time: "0.300000" }
      ]);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
