import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg preserves native headphone loading for unequal stereo responses", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  // Recorded FFmpeg 5.1.4 PCM16 output, matching the 7.0.2 coefficient loader.
  // Each tuple is [frame, left ear, right ear]; all unlisted frames are zero.
  const retained = [[0, 1024, 4096], [512, 2048, 1024], [1024, -512, -2048], [1536, -1024, -512]] as const;
  const cleared = [[0, 1024, 4096], [1024, -512, -2048]] as const;
  const delayed = [[512, 1024, 4096], [1536, -512, -2048]] as const;
  const long = [[0, 4096, -2048], [512, 2048, 1024], [1024, -2048, 1024], [1536, -1024, -512]] as const;
  try {
    const longIr = Buffer.alloc(513 * 4);
    longIr.writeInt16LE(16384, 0);
    longIr.writeInt16LE(-8192, 2);
    longIr.writeInt16LE(8192, 512 * 4);
    longIr.writeInt16LE(4096, 512 * 4 + 2);
    await writeFuseFile(fs, "/long", longIr);
    for (const [type, shortLength, longFirst, activeChannel, samples] of [
      ["freq", 1, true, 1, retained],
      ["freq", 1, false, 0, cleared],
      ["freq", 513, true, 1, cleared],
      ["freq", 1, true, 0, long],
      ["time", 1, true, 1, delayed],
      ["time", 1, false, 0, delayed],
      ["time", 513, true, 1, cleared],
      ["time", 1, true, 0, long]
    ] as const) {
      const source = Buffer.alloc(1537 * 4);
      source.writeInt16LE(8192, activeChannel * 2);
      source.writeInt16LE(-4096, 1024 * 4 + activeChannel * 2);
      const shortIr = Buffer.alloc(shortLength * 4);
      shortIr.writeInt16LE(4096, 0);
      shortIr.writeInt16LE(16384, 2);
      await writeFuseFile(fs, "/in", source);
      await writeFuseFile(fs, "/short", shortIr);
      const inputs = ["/in", ...(longFirst ? ["/long", "/short"] : ["/short", "/long"])]
        .map(path => `-f s16le -ar 8000 -ac 2 -i ${path}`).join(" ");
      const label = `${type}, short=${shortLength}, longFirst=${longFirst}, channel=${activeChannel}`;
      const result = await shell.exec(`ffmpeg -v error -y ${inputs} `
        + `-filter_complex '[0:a][1:a][2:a]headphone=map=FL|FR:type=${type}:size=1024:gain=6[o]' `
        + "-map '[o]' -f s16le /out");
      assert.equal(result.exitCode, 0, `${label}: ${result.stderr}`);
      const expected = Buffer.alloc(source.length);
      for (const [frame, left, right] of samples) {
        expected.writeInt16LE(left, frame * 4);
        expected.writeInt16LE(right, frame * 4 + 2);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, label);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
