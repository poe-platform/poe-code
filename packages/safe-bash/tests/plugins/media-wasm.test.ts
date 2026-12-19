import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";
import { ffprobeCommands } from "../../src/lazy-optional.js";
import { audioCommands } from "../../src/commands/audio/index.js";

test("default media adapters execute upstream Wasm commands through shell pipes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffmpegCommands()).use(imagemagickCommands());
  try {
    const version = await shell.exec("ffmpeg -version");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.ok(version.stdout.includes("ffmpeg version 8.0.1"), version.stdout);
    const imageVersion = await shell.exec("magick -version");
    assert.equal(imageVersion.exitCode, 0, imageVersion.stderr);
    assert.ok(imageVersion.stdout.includes("ImageMagick 7.1.2-38"), imageVersion.stdout);
    const audio = await shell.exec("ffmpeg -v error -f lavfi -i sine=d=0.01:r=8000 -f wav pipe:1 | ffprobe -v error -show_entries stream=codec_name -of csv=p=0 pipe:0");
    assert.equal(audio.exitCode, 0, audio.stderr);
    assert.equal(audio.stdout.trim(), "pcm_s16le");
    const image = await shell.exec("magick -size 2x3 xc:red png:- | identify -format '%wx%h' -");
    assert.equal(image.exitCode, 0, image.stderr);
    assert.equal(image.stdout, "2x3");
    const pdf = await shell.exec("magick -size 12x8 xc:red /page.pdf; magick -density 144 /page.pdf /page.png; identify -format '%wx%h' /page.png");
    assert.equal(pdf.exitCode, 0, pdf.stderr);
    assert.equal(pdf.stdout, "24x16");
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const [name, plugin] of [["standalone lazy ffprobe", ffprobeCommands], ["audio", audioCommands]] as const) test(`${name} uses upstream Wasm ffprobe`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(plugin());
  try {
    const result = await shell.exec("ffprobe -version");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.includes("ffprobe version 8.0.1"), result.stdout);
  } finally { await shell.dispose(); await fs.destroy(); }
});
