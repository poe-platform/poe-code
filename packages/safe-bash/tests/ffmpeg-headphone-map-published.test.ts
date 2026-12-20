import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg preserves the native headphone map distinction between processing modes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({
    limits: { maxInputBytes: 4096, maxOutputBytes: 4096 }
  }));
  try {
    const source = Buffer.alloc(16 * 4);
    source.writeInt16LE(8192, 0);
    source.writeInt16LE(-4096, 2);
    await writeFuseFile(fs, "/in", source);
    await writeFuseFile(fs, "/left", Buffer.from("00400020", "hex"));
    await writeFuseFile(fs, "/right", Buffer.from("00e00040", "hex"));
    await writeFuseFile(fs, "/packed", Buffer.from("0040002000e00040", "hex"));

    // Recorded FFmpeg 5.1.4 PCM16 bytes, corroborated by the 7.0.2 HRTF lookup:
    // frequency mode cancels the response permutation; time mode preserves it.
    // The remaining 15 frames are silent. Gain 6 cancels stereo normalization.
    for (const hrir of ["stereo", "multich"]) {
      const responses = hrir === "stereo"
        ? "-f s16le -ar 8000 -ac 2 -i /left -f s16le -ar 8000 -ac 2 -i /right"
        : "-f s16le -ar 8000 -ac 4 -i /packed";
      const pads = hrir === "stereo" ? "[0:a][1:a][2:a]" : "[0:a][1:a]";
      for (const [type, map, firstFrame] of [
        ["freq", "FL|FR", "00140000"],
        ["freq", "FR|FL", "00140000"],
        ["time", "FL|FR", "00140000"],
        ["time", "FR|FL", "00f0000c"],
        ["", "FR|FL", "00140000"]
      ] as const) {
        const label = `${hrir}, ${type || "default"}, ${map}`;
        const result = await shell.exec("ffmpeg -v error -y -f s16le -ar 8000 -ac 2 -i /in "
          + `${responses} -filter_complex '${pads}headphone=map=${map}`
          + `${type ? `:type=${type}` : ""}:size=1024:gain=6:hrir=${hrir}[o]' -map '[o]' -f s16le /out`);
        assert.equal(result.exitCode, 0, `${label}: ${result.stderr}`);
        assert.equal(result.stdout, "", label);
        assert.equal(result.stderr, "", label);
        const expected = Buffer.alloc(source.length);
        expected.set(Buffer.from(firstFrame, "hex"));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, label);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), source);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
