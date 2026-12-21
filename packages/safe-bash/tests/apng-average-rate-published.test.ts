import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-average-rate.json" with { type: "json" };

for (const fixture of [fixtures[0]!, fixtures[10]!]) {
  test(`bundled FFprobe preserves independent APNG rates for ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
    try {
      await writeFuseFile(fs, "/clip.png", Buffer.from(fixture.inputHex, "hex"));
      const result = await shell.exec("ffprobe -v error -f apng -count_packets -show_entries stream=time_base,r_frame_rate,avg_frame_rate,duration_ts,nb_frames,nb_read_packets -of json /clip.png");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), { programs: [], stream_groups: [], streams: [fixture.stream] });
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
