import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

// FFprobe 7.0.2: metadata includes the 312-sample Opus pre-skip.
// The Vorbis control has 32 samples at 8000 Hz and no pre-skip.
for (const [file, timeBase, durationTs, duration, size, bitRate] of [
  ["probe-ogg/opus-preskip.ogg", "1/48000", 5112, "0.106500", "1983", "148957"],
  ["ogg-chapters/vorbis-none.ogg", "1/8000", 32, "0.004000", "2813", "5626000"]
] as const) {
  test(`bundled ffprobe preserves Ogg duration and bitrate for ${file}`, async () => {
    const bytes = readFileSync(new URL(`../fixtures/${file}`, import.meta.url));
    const fs = await fixture({ "input.ogg": bytes });
    const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
    try {
      for (const format of ["", "-f ogg"]) {
        const result = await shell.exec(`ffprobe -v error ${format} -show_entries stream=index,duration,duration_ts,time_base:format=duration,size,bit_rate -of json input.ogg`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const parsed = JSON.parse(result.stdout);
        assert.deepEqual(parsed.streams, [{ index: 0, time_base: timeBase, duration_ts: durationTs, duration }]);
        assert.deepEqual(parsed.format, { duration, size, bit_rate: bitRate });
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
