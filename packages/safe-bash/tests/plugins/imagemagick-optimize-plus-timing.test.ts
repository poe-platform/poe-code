import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

// Recorded ImageMagick 7.1.2-37 results: truncate each duration to milliseconds,
// sum the equal frames, then truncate to centiseconds (433 + 566 -> 99 ticks).
for (const { delays, ticks, merged, coalesce = false } of [
  { delays: [13, 17], ticks: 30, merged: 99 },
  { delays: [13, 17], ticks: 30, merged: 99, coalesce: true },
  { delays: [1, 2], ticks: 3, merged: 99 },
  { delays: [1, 1], ticks: 24, merged: 8 },
  { delays: [4, 8], ticks: 100, merged: 12 },
]) {
  test(`bundled OptimizePlus merges ${delays.join("+")}/${ticks} delays (coalesce=${coalesce})`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(imagemagickCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    // Independent, uncompressed RGBA MIFF frames: red followed by equal blues.
    const input = Buffer.concat([
      { delay: 7, rate: 100, pixel: [255, 0, 0, 255] },
      ...delays.map(delay => ({ delay, rate: ticks, pixel: [0, 0, 255, 255] })),
    ].flatMap(({ delay, rate, pixel }) => [
      Buffer.from("id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\n"
        + "columns=1 rows=1 depth=8\ncolorspace=sRGB compression=None\npage=1x1+0+0\n"
        + `delay=${delay} ticks-per-second=${rate} dispose=None\niterations=0\n\f\n:\x1a`),
      Buffer.from(pixel),
    ]));
    await writeFuseFile(fs, "/in.miff", input);
    const result = await shell.exec(`convert /in.miff -layers OptimizePlus${coalesce ? " -coalesce" : ""} -depth 8 /out.miff`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out.miff")).toString("latin1");
    const timing = output.split("id=ImageMagick").slice(1).map(frame => {
      const header = frame.slice(0, frame.indexOf("\x1a")).split(/\s+/);
      return [header.find(field => field.startsWith("delay=")), header.find(field => field.startsWith("ticks-per-second="))];
    });
    assert.deepEqual(timing, [["delay=7", "ticks-per-second=100"], [`delay=${merged}`, "ticks-per-second=100"]]);
  });
}
