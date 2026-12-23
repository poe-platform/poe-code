import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-empty-image-seek.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: both H264 MP4 inputs produce one PNG at zero,
// and exit successfully without creating a file when seeking past the end.
for (const [name, fixture] of Object.entries(fixtures)) {
  for (const target of ["out.png", "out%02d.png"]) {
    for (const seek of [0, 2]) {
      test(`bundled FFmpeg image seek: ${name}, ${target}, ${seek}s`, async () => {
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
        const input = Buffer.from(fixture.inputHex, "hex");
        try {
          await writeFuseFile(fs, "/in.mp4", input);
          const result = await shell.exec(`ffmpeg -v error -y -i in.mp4 -ss ${seek} `
            + `-frames:v 1 -c:v png -pix_fmt gray ${target}`,
          { signal: AbortSignal.timeout(10000) });
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stdout, "");
          assert.equal(result.stderr, "");
          const output = target === "out.png" ? "out.png" : "out01.png";
          const names = (await readFuseDirectory(fs, "/"))
            .map(entry => new TextDecoder().decode(entry.name)).sort();
          assert.deepEqual(names, seek === 0 ? ["in.mp4", output] : ["in.mp4"]);
          if (seek === 0) {
            const image = await readFuseFile(fs, `/${output}`);
            assert.deepEqual(Buffer.from(image.subarray(0, 8)), Buffer.from("89504e470d0a1a0a", "hex"));
          }
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
        } finally {
          await shell.dispose();
          await fs.destroy();
        }
      });
    }
  }
}

for (const invalid of ["seek", "input"]) {
  test(`bundled FFmpeg rejects invalid ${invalid} for single-image output`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    const input = invalid === "input" ? Buffer.from("invalid MP4")
      : Buffer.from(fixtures.ties.inputHex, "hex");
    try {
      await writeFuseFile(fs, "/in.mp4", input);
      const result = await shell.exec(`ffmpeg -v error -y -i in.mp4 -ss ${invalid === "seek" ? "invalid" : "2"} `
        + "-frames:v 1 -c:v png -pix_fmt gray out.png",
      { signal: AbortSignal.timeout(10000) });
      assert.notEqual(result.exitCode, 0);
      assert.notEqual(result.stderr, "");
      assert.equal(result.stdout, "");
      const names = (await readFuseDirectory(fs, "/"))
        .map(entry => new TextDecoder().decode(entry.name));
      assert.deepEqual(names, ["in.mp4"]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
