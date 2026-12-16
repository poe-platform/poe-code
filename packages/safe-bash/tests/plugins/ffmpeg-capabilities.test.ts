import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffmpeg and ffprobe distinguish portable codecs and discover implemented filters", async () => {
  const fs = await fixture({ "keep": "unchanged" });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands());
  try {
    for (const command of ["ffmpeg", "ffprobe"]) {
      const codecs = await shell.exec(`${command} -codecs`);
      assert.equal(codecs.exitCode, 0, codecs.stderr);
      const rows = codecs.stdout.split("\n").map(line => line.trim().split(" ").filter(Boolean));
      assert.equal(rows.find(row => row[1] === "hevc")?.[0]?.slice(0, 3), "..V");
      assert.equal(rows.find(row => row[1] === "h264")?.[0]?.slice(0, 3), "DEV");
      const filters = await shell.exec(`${command} -filters`);
      assert.equal(filters.exitCode, 0, filters.stderr);
      assert.ok(filters.stdout.includes("loudnorm"));
      assert.ok(filters.stdout.includes("xfade"));
    }
    const converted = await shell.exec("ffmpeg -v error -f lavfi -i sine=r=8000:d=0.01 -af volume=0.5 /tone.wav");
    assert.equal(converted.exitCode, 0, converted.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/keep")), "unchanged");
  } finally { await shell.dispose(); }
});
