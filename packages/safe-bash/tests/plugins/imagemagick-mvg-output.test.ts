import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

const drawing = Buffer.from("push graphic-context\nviewbox 0 0 4 3\nfill white\n"
  + "rectangle 0,0 3,2\nfill red\nrectangle 0,0 0,2\nfill \"#4080c0\"\n"
  + "rectangle 2,1 3,2\npop graphic-context\n");
const pixels = [
  [255, 0, 0], [255, 255, 255], [255, 255, 255], [255, 255, 255],
  [255, 0, 0], [255, 255, 255], [64, 128, 192], [64, 128, 192],
  [255, 0, 0], [255, 255, 255], [64, 128, 192], [64, 128, 192],
];
const control = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Buffer.from(pixels.flat())]);

test("bundled MVG output retains drawing bytes at the requested path and preserves pixels", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(imagemagickCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/draw.mvg", drawing);
  await writeFuseFile(fs, "/control.ppm", control);
  // Recorded ImageMagick 7.1.2-35 behavior: export the original 146-byte drawing.
  for (const command of [
    "magick MVG:draw.mvg MVG:out.mvg",
    "magick MVG:out.mvg -depth 8 rgba:draw.rgba",
    "magick control.ppm -depth 8 rgba:control.rgba",
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.mvg")), drawing);
  await assert.rejects(readFuseFile(fs, "/MVG:out.mvg"));
  const rgba = Buffer.from(pixels.flatMap(pixel => [...pixel, 255]));
  for (const path of ["/draw.rgba", "/control.rgba"]) {
    assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), rgba);
  }
  const metadata = await shell.exec("magick MVG:out.mvg -format '%m:%wx%h' info:");
  assert.equal(metadata.exitCode, 0, metadata.stderr);
  assert.equal(metadata.stdout, "MVG:4x3");
  assert.equal(metadata.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/draw.mvg")), drawing);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/control.ppm")), control);
});

for (const [input, options, error] of [
  ["control.ppm", "", "no image vector graphics"],
  ["MVG:draw.mvg", "-limit memory 0 -limit map 0 -limit disk 0", "cache resources exhausted"],
  ["MVG:draw.mvg", "-limit time 0", "time limit exceeded"],
] as const) test(`bundled MVG output rejects ${error} without publishing files`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(imagemagickCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/draw.mvg", drawing);
  await writeFuseFile(fs, "/control.ppm", control);
  const result = await shell.exec(`magick ${options} ${input} MVG:out.mvg`);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(error), result.stderr);
  await assert.rejects(readFuseFile(fs, "/out.mvg"));
  await assert.rejects(readFuseFile(fs, "/MVG:out.mvg"));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/draw.mvg")), drawing);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/control.ppm")), control);
});
