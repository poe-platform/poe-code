import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("roundtrips compressed photo formats through the sips plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(`P3\n16 16\n255\n${"255 0 0\n".repeat(256)}`);
  await writeFuseFile(fs, "/in.ppm", input);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    for (const format of ["heic", "heif", "avif", "png"]) {
      const encoded = await shell.exec(`sips -s format ${format} /in.ppm --out /photo.${format}`);
      assert.equal(encoded.exitCode, 0, encoded.stderr);
      assert.equal(encoded.stdout, `/in.ppm\n  /photo.${format}\n`);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/photo.${format}`)).includes("POEHEIF1"), false);
      const decoded = await shell.exec(`sips -s format ppm /photo.${format} --out /out.ppm`);
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      const pixels = await readFuseFile(fs, "/out.ppm");
      assert.equal(new TextDecoder().decode(pixels.subarray(0, 13)), "P6\n16 16\n255\n");
      for (let offset = 13; offset < pixels.length; offset += 3) {
        assert.ok(pixels[offset]! > 250);
        assert.ok(pixels[offset + 1]! < 5);
        assert.ok(pixels[offset + 2]! < 5);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/in.ppm"), input);
  } finally {
    await shell.dispose();
  }
});
