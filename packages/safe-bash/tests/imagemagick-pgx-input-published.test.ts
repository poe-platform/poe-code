import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// PGX fixture written and independently decoded by ImageMagick 7.1.2-37 Q8:
// 64x64, unsigned 8-bit grayscale, one byte per pixel after the 16-byte header.
const input = readFileSync(new URL("./fixtures/imagemagick-input.pgx", import.meta.url));

test("bundled ImageMagick reads PGX by filename and explicit coder", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.pgx", input);
    for (const source of ["input.pgx", "pgx:input.pgx", "PGX:input.pgx"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stderr, "");
      assert.equal(identified.stdout, "PGX 64 64;");

      const converted = await shell.exec(`magick ${source} -depth 8 output.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      assert.equal(converted.stderr, "");
      const image = decodeImage(await readFuseFile(fs, "/output.png"));
      assert.equal(image.width, 64);
      assert.equal(image.height, 64);
      assert.deepEqual(image.data, Uint8Array.from([...input.subarray(16)].flatMap(value => [value, value, value, 255])));
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const mode of ["redirection", "sdk"] as const) {
  test(`bundled ImageMagick reads PGX through ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    // 16-bit 1x3 PGX: [0, 154, 65535], checked with OpenJPEG 2.5.0.
    const pgx = Buffer.from("UEcgTUwgKyAxNiAxIDMKAAAAmv//", "base64");
    try {
      await writeFuseFile(fs, "/in.pgx", pgx);
      const result = await shell.exec(
        `magick pgx:- -depth 16 -endian MSB rgba:out.rgba${mode === "redirection" ? " < in.pgx" : ""}`,
        { signal: AbortSignal.timeout(8000), ...(mode === "sdk" ? { stdin: pgx } : {}) },
      );
      assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgba")),
        Buffer.from("AAAAAAAA//8AmgCaAJr/////////////", "base64"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pgx")), pgx);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
