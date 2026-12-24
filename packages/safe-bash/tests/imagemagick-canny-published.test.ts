import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import { Shell } from "../src/shell/index.js";

// ImageMagick 7.1.2-35 and -38 Q16-HDRI: every RGBA8 pixel of a 4x3 color ramp.
const opaque = "000000ff2f0d61ff5e1ac2ff8d2723ff13471dff42547eff7161dfffa06e40ff268e3aff559b9bff84a8fcffb3b55dff";
const mixedAlpha = "000000ff2f0d61805e1ac2008d27234013471d8042547e007161df40a06e40ff268e3a00559b9b4084a8fcffb3b55d80";
const edge = "000000ffffffffffffffffff000000ff000000ffffffffffffffffffffffffff000000ffffffffff000000ff000000ff";
const tile = "000000ffffffffff000000ffffffffff000000ffffffffff000000ffffffffffffffffffffffffffffffffffffffffff";
const header = Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");

for (const { name, pixels, options, expected } of [
  { name: "default", pixels: opaque, options: [], expected: edge },
  { name: "alpha off", pixels: opaque, options: ["-alpha", "off"], expected: edge },
  { name: "alpha set", pixels: opaque, options: ["-alpha", "set"], expected: edge },
  { name: "RGB", pixels: opaque, options: ["-channel", "RGB"], expected: edge },
  { name: "RGBA", pixels: opaque, options: ["-channel", "RGBA"], expected: edge },
  { name: "edge", pixels: opaque, options: ["-virtual-pixel", "edge"], expected: edge },
  { name: "tile", pixels: opaque, options: ["-virtual-pixel", "tile"], expected: tile },
  { name: "mixed alpha disabled", pixels: mixedAlpha, options: ["-alpha", "off"], expected: edge },
]) {
  test(`bundled Canny matches the color ramp with ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.concat([header, Buffer.from(pixels, "hex")]);
    const stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in.pam", input);
      const result = await createMagickCommand().execute({
        command: "magick", args: ["/in.pam", ...options, "-canny", "0x1+10%+30%", "-depth", "8",
          "-write", "png32:/out.gif", "rgba:/out.raw"],
        fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(5000),
        stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected);
      const png = decodeImage(await readFuseFile(fs, "/out.gif"));
      assert.equal(png.width, 4);
      assert.equal(png.height, 3);
      assert.equal(Buffer.from(png.data).toString("hex"), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pam")), input);
    } finally { await fs.destroy(); }
  });
}

test("shell convert preserves Canny edge bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pam", Buffer.concat([header, Buffer.from(opaque, "hex")]));
    const result = await shell.exec("convert /in.pam -canny '0x1+10%+30%' -depth 8 rgba:-");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), edge);
  } finally { await shell.dispose(); await fs.destroy(); }
});
