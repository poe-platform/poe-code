import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/portable.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/portable.js";
import { fixture } from "../commands/helpers.js";

for (const probe of [true, false]) {
  test(`bundled ${probe ? "ffprobe" : "ffmpeg"} admits buffered input before copying`, async () => {
    // FFprobe also reserves scratch for encoding its JSON report.
    for (const maxMemoryBytes of [1, probe ? 1024 : 8]) {
      const fs = await fixture({ "input.raw": Uint8Array.of(1, 2, 3, 4) });
      const shell = new Shell({ fs, cwd: "/work" }).use((probe ? ffprobeCommands : ffmpegCommands)({ limits: { maxMemoryBytes } }));
      try {
        const result = await shell.exec(probe
          ? "ffprobe -f rawvideo -video_size 1x1 -pixel_format rgb24 -show_entries format=size -of json input.raw"
          : "ffmpeg -f s16le -ar 8000 -ac 1 -i input.raw -c:a copy -f s16le pipe:1");
        if (maxMemoryBytes === 1) {
          assert.equal(result.exitCode, 1);
          assert.ok(result.stderr.includes("maxMemoryBytes"), result.stderr);
          assert.equal(result.stdout, "");
        } else {
          assert.equal(result.exitCode, 0, result.stderr);
          if (probe) assert.deepEqual(JSON.parse(result.stdout), { format: { size: "4" } });
          else assert.equal(Buffer.from(result.stdout).toString("hex"), "01020304");
        }
      } finally { await shell.dispose(); }
    }
  });
}
