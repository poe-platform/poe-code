import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg honors explicit video codecs in Matroska", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    const input = await shell.exec("ffmpeg -v error -f lavfi -i testsrc2=size=16x16:rate=20:duration=0.2 -c:v libx264 /clip.mp4");
    assert.equal(input.exitCode, 0, input.stderr);

    for (const filter of ["", "-vf hflip"]) {
      for (const codec of ["definitely_not_a_real_codec", "libopenjpeg"]) {
        await t.test(`rejects unavailable ${codec} ${filter}`, async () => {
          await writeFuseFile(fs, "/rejected.mkv", new TextEncoder().encode("KEEP"));
          for (const output of ["/rejected.mkv", "/missing.mkv"]) {
            const result = await shell.exec(`ffmpeg -v error -y -i /clip.mp4 -t 0.2 -an ${filter} -c:v ${codec} ${output}`);
            assert.notEqual(result.exitCode, 0);
            assert.ok(result.stderr.includes(`Unknown encoder '${codec}'`), result.stderr);
            assert.equal(result.stdout, "");
          }
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/rejected.mkv")), "KEEP");
          await assert.rejects(readFuseFile(fs, "/missing.mkv"), { code: "ENOENT" });
        });
      }

      await t.test(`FFV1 preserves decoded pixels ${filter}`, async () => {
        const encoded = await shell.exec(`ffmpeg -v error -y -i /clip.mp4 -t 0.2 -an ${filter} -c:v ffv1 /lossless.mkv`);
        assert.equal(encoded.exitCode, 0, encoded.stderr);
        const probe = await shell.exec("ffprobe -v error -count_frames -show_entries stream=codec_name,nb_read_frames -of json /lossless.mkv");
        assert.equal(probe.exitCode, 0, probe.stderr);
        assert.deepEqual(JSON.parse(probe.stdout).streams, [{ codec_name: "ffv1", nb_read_frames: "4" }]);

        const expected = await shell.exec(`ffmpeg -v error -y -i /clip.mp4 -t 0.2 -an ${filter} -pix_fmt yuv420p -f rawvideo /expected.raw`);
        assert.equal(expected.exitCode, 0, expected.stderr);
        const decoded = await shell.exec("ffmpeg -v error -y -i /lossless.mkv -pix_fmt yuv420p -f rawvideo /actual.raw");
        assert.equal(decoded.exitCode, 0, decoded.stderr);
        const pixels = await readFuseFile(fs, "/expected.raw");
        assert.equal(pixels.length, 16 * 16 * 3 / 2 * 4);
        assert.deepEqual(await readFuseFile(fs, "/actual.raw"), pixels);
      });
    }

    for (const codec of ["libx264", "copy"]) {
      await t.test(`retains supported ${codec}`, async () => {
        const result = await shell.exec(`ffmpeg -v error -y -i /clip.mp4 -t 0.2 -an -c:v ${codec} /supported.mkv`);
        assert.equal(result.exitCode, 0, result.stderr);
        const probe = await shell.exec("ffprobe -v error -count_frames -show_entries stream=codec_name,nb_read_frames -of json /supported.mkv");
        assert.equal(probe.exitCode, 0, probe.stderr);
        assert.deepEqual(JSON.parse(probe.stdout).streams, [{ codec_name: "h264", nb_read_frames: "4" }]);
      });
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
