import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseMkv } from "@poe-code/mp4-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg applies numeric disposition masks without changing copied AAC packets", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = readFileSync(new URL("../../safe-bash-command-ffmpeg/src/fixtures/accessibility-audio.mkv", import.meta.url));
  const source = parseMkv(input);
  assert.deepEqual(source.tracks.map(track => track.codecDescriptions[0]!.formatFourCC), ["mp4a", "mp4a"]);
  try {
    await writeFuseFile(fs, "/in.mkv", input);
    // Recorded FFmpeg masks: default=1, forced=64, hearing_impaired=128,
    // visual_impaired=256. Signed operands OR or AND-NOT the input flags.
    for (const selector of ["a:1", "1"]) {
      for (const [value, expected] of [
        ["64", ["forced"]],
        ["128", ["hearing_impaired"]],
        ["256", ["visual_impaired"]],
        ["192", ["forced", "hearing_impaired"]],
        ["0x40", ["forced"]],
        ["+64", ["forced", "hearing_impaired"]],
        ["-128", []],
        ["+64-128", ["forced"]],
        ["0", []],
        ["1", ["default"]],
        ["+0", ["hearing_impaired"]],
        ["-0", ["hearing_impaired"]],
        ["default+0", ["default"]],
        ["+forced-0", ["forced", "hearing_impaired"]],
        ["forced", ["forced"]],
        ["+forced", ["forced", "hearing_impaired"]],
        ["-hearing_impaired", []],
        // Only the last matching option applies, relative to the input track.
        [`64 -disposition:${selector} +256`, ["hearing_impaired", "visual_impaired"]],
        [`unknown -disposition:${selector} 64`, ["forced"]]
      ] as const) {
        const options = `-disposition:${selector} ${value}`;
        const result = await shell.exec(`ffmpeg -y -v error -i /in.mkv -map 0:a -c copy ${options} /out.mkv`);
        assert.equal(result.exitCode, 0, `${options}: ${result.stderr}`);
        // Read Matroska flags and AAC packet bytes independently of FFprobe.
        const output = parseMkv(Buffer.from(await readFuseFile(fs, "/out.mkv")));
        assert.deepEqual(output.tracks.map(track => Object.entries(track.disposition ?? {})
          .filter(([, enabled]) => enabled).map(([name]) => name).sort()), [["default"], expected], options);
        assert.deepEqual(output.tracks.map(track => track.samples.map(sample => sample.data)),
          source.tracks.map(track => track.samples.map(sample => sample.data)), options);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
