import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";

test("bundled FFprobe reports the signed unknown duration of the final LRC packet", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffprobeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.lrc", new TextEncoder().encode("[00:01.25]Hello world\n[00:03.00]Second line\n"));
  for (const format of ["", "-f lrc"]) {
    const result = await shell.exec(`ffprobe -v error ${format} -show_entries packet=pts,pts_time,duration,duration_time -of json /in.lrc`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    // Upstream FFprobe 8 uses microseconds for LRC, retaining the signed sentinel.
    assert.deepEqual(JSON.parse(result.stdout), { packets: [
      { pts: 1250000, pts_time: "1.250000", duration: 1750000, duration_time: "1.750000" },
      { pts: 3000000, pts_time: "3.000000", duration: -1, duration_time: "-0.000001" }
    ] });
  }
});
