import assert from "node:assert/strict";
import test from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

test("published imagemagick uses the first solid frame for GIF screen backgrounds", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(imagemagickCommands());
  t.after(() => shell.dispose());
  for (const [options, rgb] of [
    ["", [255, 0, 0]],
    ["-background black", [255, 0, 0]],
    ["-background red -reverse", [0, 0, 255]],
  ] as const) {
    const result = await shell.exec(
      `magick -size 2x2 xc:red xc:blue ${options} -loop 4 /out.gif`
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const bytes = await readFuseFile(fs, "/out.gif");
    const offset = 13 + bytes[11]! * 3;
    assert.deepEqual([...bytes.subarray(offset, offset + 3)], rgb);
  }
});

test("published imagemagick restores the canvas across transient frame chains", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(imagemagickCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec([
    "magick '(' -size 2x1 -delay 1x24 -dispose None xc:red -repage 4x3+1+0 ')'",
    "'(' -size 1x1 -delay 10 -dispose Previous xc:blue -repage 4x3+2+1 ')'",
    "'(' -size 1x1 -delay 1x3 -dispose Previous xc:yellow -repage 4x3+0+2 ')'",
    "'(' -size 1x1 -delay 5x50 -dispose None xc:white -repage 4x3+3+0 ')'",
    "-loop 4 -background black -coalesce -layers OptimizeFrame -format '%s:%wx%h%O:%T:%D;' info:",
  ].join(" "));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0:4x3+0+0:1:None;1:1x1+2+1:10:Previous;2:1x1+0+2:1:Previous;3:1x1+3+0:5:Previous;");
});

// Visible canvases from ImageMagick 7.1.2-37; hidden transparent RGB is immaterial.
const colors: Record<string, string> = {
  r: "ff0000ff", g: "00ff00ff", b: "0000ffff", y: "ffff00ff",
  c: "00ffffff", m: "ff00ffff", x: "58636fff", ".": "00000000",
};

function rgba(pixels: string): Buffer {
  return Buffer.from([...pixels].map(pixel => colors[pixel]).join(""), "hex");
}

function assertVisiblePixels(actual: Uint8Array, expected: string): void {
  const visible = actual.slice();
  for (let i = 0; i < visible.length; i += 4) {
    if (visible[i + 3] === 0) visible.fill(0, i, i + 3);
  }
  assert.deepEqual(Buffer.from(visible), rgba(expected));
}

for (const { name, first, second, frames } of [
  { name: "None/None", first: 1, second: 1,
    frames: ["rgycmxrgycmx", "rbycmgbgycmx", "rbycmgbgymmx", "rbygmgbgymmx"] },
  { name: "Background/Background", first: 2, second: 2,
    frames: ["rgycmxrgycmx", "rbycmgbgycmx", "r..cm..gymmx", "r..gm..g..mx"] },
  { name: "Previous/Background", first: 3, second: 2,
    frames: ["rgycmxrgycmx", "rbycmgbgycmx", "rgycmxrgymmx", "rgygmxrg..mx"] },
]) test(`published imagemagick preserves overlapping transparent ${name} patches`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  t.after(() => shell.dispose());
  const input = Buffer.from("47494638396104000300f20000ff00000000ff00ff00ffff0000ffffff00ff58636f4d586321ff0b4e45545343415045322e30030103000021f90404070007002c000000000400030000030d082838485868082838485868090021f904090d0007002c010000000200020000030518782818090021f90409000007002c00000200020001000003037858090021f90404ff0007002c03000000010001000003022809003b", "hex");
  // Change only the two middle graphic-control disposal fields.
  input[input.indexOf(Buffer.from("21f904090d000700", "hex")) + 3] = first * 4 + 1;
  input[input.indexOf(Buffer.from("21f9040900000700", "hex")) + 3] = second * 4 + 1;
  await writeFuseFile(fs, "/input.gif", input);
  for (const options of ["", "-layers Optimize", "-coalesce -layers Optimize"]) {
    const result = await shell.exec(
      `magick /input.gif ${options} -write /out.gif -coalesce -depth 8 -write rgba:/active -format '%T;' info:`
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "7;13;0;255;");
    assertVisiblePixels(await readFuseFile(fs, "/active"), frames.join(""));
    const playback = decodeImage(await readFuseFile(fs, "/out.gif"), { animated: true });
    assert.deepEqual(playback.delay, [70, 130, 0, 2550]);
    assertVisiblePixels(playback.data, frames.join(""));
  }
});

test("published imagemagick restores partially overlapping transient patches", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  t.after(() => shell.dispose());
  const frames = ["rr..........", "rr..bb......", "rr...gg.....", "rr.........."];
  for (const [i, pixels] of frames.entries()) {
    await writeFuseFile(fs, `/f${i}.pam`, Buffer.concat([
      Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), rgba(pixels),
    ]));
  }
  const input = frames.map((_, i) => `'(' -delay ${i + 2} -dispose Background /f${i}.pam ')'`).join(" ");
  for (const background of ["black", "white"]) {
    const result = await shell.exec(
      `magick ${input} -loop 4 -background ${background} -layers Optimize -write /out.gif -format '%s:%wx%h%O:%T:%D;' -write info:/metadata -depth 8 rgba:/patches`
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    // Recorded with ImageMagick 7.1.2-35 and 7.1.2-38.
    assert.equal(Buffer.from(await readFuseFile(fs, "/metadata")).toString(),
      "0:2x1+0+0:2:None;1:2x1+0+1:3:Previous;2:2x1+1+1:4:Previous;3:1x1-1-1:5:Previous;");
    assertVisiblePixels(await readFuseFile(fs, "/patches"), "rrbbgg.");
    const playback = decodeImage(await readFuseFile(fs, "/out.gif"), { animated: true });
    assert.deepEqual(playback.delay, [20, 30, 40, 50]);
    assert.equal(playback.loop, 4);
    assertVisiblePixels(playback.data, frames.join(""));
  }
});
