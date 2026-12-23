import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

const input = Buffer.concat([
  Buffer.from("P7\nWIDTH 4\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
  Buffer.from("ff00000000ff00400000ff80ffffffff", "hex"),
]);
const mask = Buffer.concat([Buffer.from("P5\n4 1\n255\n"), Buffer.from("004080ff", "hex")]);

// Recorded ImageMagick 7.1.2-35 Q16-HDRI samples, including write-mask normalization.
for (const [option, expected] of [["-read-mask", "004080ff"], ["-write-mask", "003040ff"]]) {
  test(`bundled ImageMagick exports ${option} as grayscale MASK pixels`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in.pam", input);
    await writeFuseFile(fs, "/mask.pgm", mask);

    const result = await shell.exec(`magick in.pam ${option} mask.pgm MASK:out.pam`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out.pam"));
    assert.equal(output.toString("ascii", 0, output.length - 4),
      "P7\nWIDTH 4\nHEIGHT 1\nDEPTH 1\nMAXVAL 255\nTUPLTYPE GRAYSCALE\nENDHDR\n");
    assert.equal(output.subarray(-4).toString("hex"), expected);

    for (const [args, hex] of [
      ["out.pam -depth 8 gray:/out.raw", expected],
      ["in.pam -depth 8 rgba:/out.raw", "ff00000000ff00400000ff80ffffffff"],
      ["in.pam -alpha extract -depth 8 gray:/out.raw", "004080ff"],
    ]) {
      const decoded = await shell.exec(`magick ${args}`);
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.equal(decoded.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), hex);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pam")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/mask.pgm")), mask);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["in.pam", "mask.pgm", "out.pam", "out.raw"]);
  });
}

test("bundled ImageMagick rejects MASK output without a mask and preserves input files", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.pam", input);
  const result = await shell.exec("magick in.pam MASK:out.pam");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("image does not have an mask channel"), result.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pam")), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["in.pam"]);
});

test("bundled ImageMagick preserves MASK destinations when output exceeds its limit", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxFileBytes: 64 } }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const original = Buffer.from("KEEP");
  await writeFuseFile(fs, "/out.pam", original);
  const result = await shell.exec("magick -size 4x1 xc:red -read-mask xc:white MASK:out.pam");
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("limit"), result.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.pam")), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["out.pam"]);
});
