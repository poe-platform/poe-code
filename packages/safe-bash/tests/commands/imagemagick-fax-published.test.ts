import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: 16x4 PBM with white, black and patterned rows.
// Standalone FAX pads the width; its short-image decoding is not a 16x4 roundtrip.
const input = Buffer.from("50340a313620340a0000ffffaa555aa5", "hex");
const fax = Buffer.from("0014d9a8009a82ec058009aa1d0e874e8743a1d30160023a1f1d0e874e874c058008008008008008008008", "hex");

test("published ImageMagick encodes FAX destinations and preserves PBM input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pbm", input);
    for (const command of [
      "magick in.pbm FAX:out.raw",
      "magick in.pbm out.fax",
      "magick in.pbm -write fax:written.raw PBM:control.pbm",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
    for (const path of ["/out.raw", "/out.fax", "/written.raw"]) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), fax);
    for (const path of ["/in.pbm", "/control.pbm"]) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["control.pbm", "in.pbm", "out.fax", "out.raw", "written.raw"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published ImageMagick preserves the FAX destination when output exceeds its limit", async () => {
  const fs = createMemoryFuseFileSystem(), original = Buffer.from("KEEP");
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxFileBytes: 32 } }));
  try {
    await writeFuseFile(fs, "/in.pbm", input);
    await writeFuseFile(fs, "/out.fax", original);
    const result = await shell.exec("magick in.pbm FAX:out.fax");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("limit"), result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.fax")), original);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pbm")), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["in.pbm", "out.fax"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
