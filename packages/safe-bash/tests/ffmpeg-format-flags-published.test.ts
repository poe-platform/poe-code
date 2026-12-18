import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav, parseAudio } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg composes and removes format flags without changing PCM packets", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(0, 0.25, -0.25, 0)] });
  try {
    await writeFuseFile(fs, "/in.wav", input);
    for (const [before, after, bitexact] of [
      ["", "-fflags +bitexact+autobsf", true],
      ["", "-fflags +bitexact+autobsf -fflags -bitexact", false],
      ["", "-fflags +bitexact -fflags autobsf", false],
      ["-fflags +bitexact-autobsf", "", false]
    ] as const) {
      const result = await shell.exec(`ffmpeg -y -v error ${before} -i /in.wav -c copy ${after} /out.wav`);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = await readFuseFile(fs, "/out.wav");
      assert.equal(new TextDecoder().decode(output).includes("Lavf"), !bitexact);
      assert.deepEqual(parseAudio(output).nodes.find(node => node.type === "data")!.data,
        parseAudio(input).nodes.find(node => node.type === "data")!.data);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
