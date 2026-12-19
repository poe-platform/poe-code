import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

test("bundled FFmpeg and FFprobe list unique sorted formats with their supported directions", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const probeShell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  t.after(async () => { await shell.dispose(); await probeShell.dispose(); await fs.destroy(); });

  for (const flag of ["-formats", "-muxers", "-demuxers"]) {
    const result = await shell.exec(`ffmpeg -hide_banner ${flag}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const lines = result.stdout.split("\n");
    const separator = lines.findIndex(line => line.startsWith(" --"));
    assert.ok(separator >= 0, result.stdout);
    const rows = lines.slice(separator + 1).filter(Boolean);
    const names = rows.map(line => line.slice(4).trimStart().split(" ")[0]!);
    assert.ok(names.length > 0);
    // Default string sorting matches strcmp for FFmpeg's ASCII format names.
    assert.deepEqual(names, [...new Set(names)].sort(), flag);
    const directions = new Map(rows.map((line, index) => [names[index]!, line.slice(1, 3)]));

    assert.equal(directions.get("wav"), flag === "-formats" ? "DE" : flag === "-muxers" ? " E" : "D ");
    for (const name of ["mov,mp4,m4a,3gp,3g2,mj2", "matroska,webm"]) {
      assert.equal(directions.get(name), flag === "-muxers" ? undefined : "D ", name);
    }
    for (const name of ["mov", "mp4", "matroska", "webm"]) {
      assert.equal(directions.get(name), flag === "-demuxers" ? undefined : " E", name);
    }
    if (flag !== "-formats") {
      for (const direction of directions.values()) {
        assert.equal(direction, flag === "-muxers" ? " E" : "D ");
      }
    }

    const probe = await probeShell.exec(`ffprobe -hide_banner ${flag}`);
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.equal(probe.stderr, "");
    assert.equal(probe.stdout, result.stdout, flag);
  }
});
