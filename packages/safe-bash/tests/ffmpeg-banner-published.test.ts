import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg honors info logging and hide_banner during WAV processing", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffmpegCommands());
  // 100 ms of mono PCM16 silence at 8 kHz.
  const input = Buffer.concat([
    Buffer.from("524946466406000057415645666d74201000000001000100401f0000803e0000020010006461746140060000", "hex"),
    Buffer.alloc(1600)
  ]);
  try {
    await writeFuseFile(fs, "/in", input);
    const version = await shell.exec("ffmpeg -version");
    assert.equal(version.exitCode, 0, version.stderr);
    const banner = version.stdout.split("\n")[0]!;
    assert.ok(banner.startsWith("ffmpeg version "), banner);
    for (const [options, visible, warning] of [
      ["-v info", true, true],
      ["-v info -hide_banner", false, true],
      ["-loglevel warning", false, true],
      ["-loglevel error", false, false]
    ] as const) {
      const result = await shell.exec(`ffmpeg ${options} -nostats -i /in -f null -`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr.startsWith(banner + "\n"), visible, options);
      assert.equal(result.stderr.includes("ffmpeg version "), visible, options);
      assert.equal(result.stderr.includes("Guessed Channel Layout"), warning, result.stderr);
    }
    for (const options of ["-v info", "-v info -hide_banner", "-v error"]) {
      const result = await shell.exec(`ffmpeg ${options} -nostats -i /missing.wav -f null -`);
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("No such file or directory"), result.stderr);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
