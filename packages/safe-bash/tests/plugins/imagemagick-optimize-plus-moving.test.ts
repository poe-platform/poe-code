import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

for (const count of [2, 3]) {
  test(`bundled OptimizePlus keeps ${count} overlapping moving snapshots compact`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(imagemagickCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const delays = [7, 13, 17].slice(0, count);
    // Independent uncompressed RGBA MIFF snapshots: a red 2x2 square moving
    // right across a transparent 4x3 canvas, with every input disposal None.
    const pixels = delays.map((_, x) => Buffer.from(Array.from({ length: 12 }, (_, i) =>
      i >= 4 && i % 4 >= x && i % 4 < x + 2 ? [255, 0, 0, 255] : [0, 0, 0, 0]).flat()));
    await writeFuseFile(fs, "/in.miff", Buffer.concat(delays.flatMap((delay, x) => [
      Buffer.from("id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\n"
        + "columns=4 rows=3 depth=8\ncolorspace=sRGB compression=None\npage=4x3+0+0\n"
        + `delay=${delay} ticks-per-second=100 dispose=None\niterations=0\n\f\n:\x1a`),
      pixels[x]!,
    ])));
    const optimized = await shell.exec("convert /in.miff -layers OptimizePlus -depth 8 /out.miff");
    assert.equal(optimized.exitCode, 0, optimized.stderr);
    assert.equal(optimized.stderr, "");
    // Recorded ImageMagick 7.1.2-37 rectangles, disposal and positive delays.
    const frames = await shell.exec("identify -format '%wx%h:%g:%T:%D;' /out.miff");
    assert.equal(frames.exitCode, 0, frames.stderr);
    assert.equal(frames.stdout, delays.map((delay, x) => `2x2:4x3+${x}+1:${delay}:Previous;`).join(""));
    // Normalize invisible RGB values while preserving alpha and all visible pixels.
    const coalesced = await shell.exec("convert /out.miff -coalesce -background black -alpha background -depth 8 rgba:/out.rgba");
    assert.equal(coalesced.exitCode, 0, coalesced.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgba")), Buffer.concat(pixels));
    const timing = await shell.exec("convert /out.miff -coalesce -format '%T;' info:");
    assert.equal(timing.exitCode, 0, timing.stderr);
    assert.equal(timing.stdout, delays.map(delay => `${delay};`).join(""));
  });
}
