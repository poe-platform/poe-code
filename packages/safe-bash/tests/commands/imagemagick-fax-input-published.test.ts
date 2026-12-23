import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

// Recorded with ImageMagick 7.1.2-35 Q16-HDRI from P4 PBMs. Standalone FAX
// decoding retains five rows of the 1728x8 input and one of the 16x4 input.
// Compress the repetitive wide fixture rather than generating it with the codec under test.
const wide = gunzipSync(Buffer.from("H4sIAAAAAAAA/2MQubmCYVbjFHMG4RArWb5254UXXpSMMkYZo4yhzChgHBTOGGWMMkYZFDMYRivpUcYoY7gxRivpUcYoY7gwGAQYYQgAbDU4lVUPAAA=", "base64"));
const small = Buffer.from("0014d9a8009a82ec058009aa1d0e874e8743a1d30160023a1f1d0e874e874c058008008008008008008008", "hex");

test("published ImageMagick reads standalone FAX prefixes and suffixes with native row truncation", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    for (const fixture of [
      { name: "wide", bytes: wide, width: 1728, height: 8, rows: [0, 255, 170, 85, 0] },
      { name: "small", bytes: small, width: 16, height: 4, rows: [0] },
    ]) {
      const path = `/${fixture.name}.fax`;
      await writeFuseFile(fs, path, fixture.bytes);
      const expected = Buffer.from(fixture.rows.flatMap(byte => Array.from({ length: 16 }, (_, x) => byte & (128 >> (x % 8)) ? 0 : 255)));
      for (const input of [`FAX:${path}`, path]) {
        const result = await shell.exec(`magick -size ${fixture.width}x${fixture.height} ${input} -format '%m:%wx%h' -write info:/out.meta -crop 16x${fixture.height}+0+0 +repage -depth 8 gray:/out.raw`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.meta")), `FAX:${fixture.width}x${fixture.rows.length}`);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), fixture.bytes);
      }
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["out.meta", "out.raw", "small.fax", "wide.fax"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published ImageMagick preserves standalone FAX input and output on resource denial", async () => {
  const fs = createMemoryFuseFileSystem(), original = Buffer.from("KEEP");
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/wide.fax", wide);
    await writeFuseFile(fs, "/out.raw", original);
    const result = await shell.exec("magick -limit memory 0 -limit map 0 -limit disk 0 -size 1728x8 FAX:/wide.fax -depth 8 gray:/out.raw");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /exhausted|limit/);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), original);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/wide.fax")), wide);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["out.raw", "wide.fax"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
