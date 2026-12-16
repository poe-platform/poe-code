import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { sipsCommands, createIdentifyCommand } from "../../src/commands/sips/index.js";
import { pdftoppmCommands } from "../../src/commands/pdftoppm/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";
import { sharp } from "@poe-code/image-ast";
import { decodeImage } from "@poe-code/image-ast/portable";
import { PdfDocument, rgb } from "@poe-code/pdf-ast";

describe("safe-bash sips & identify integration", () => {
  it("runs sips and identify pipelines inside virtual Shell with pdftoppm interoperability", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: fs })
      .use(sipsCommands())
      .use(imagemagickCommands())
      .use(pdftoppmCommands());

    const inputPng = await sharp({
      create: { width: 120, height: 80, channels: 4, background: "#336699ff" }
    }).png().toBuffer();
    await writeFuseFile(fs, "/hero.png", inputPng);

    const queryRes = await shell.exec("sips -g pixelWidth -g pixelHeight -g format /hero.png");
    assert.equal(queryRes.exitCode, 0);
    assert.match(queryRes.stdout, /pixelWidth: 120/);
    assert.match(queryRes.stdout, /pixelHeight: 80/);
    assert.match(queryRes.stdout, /format: png/);

    const resizeRes = await shell.exec("sips -Z 60 -s format jpeg -s formatOptions 85 /hero.png --out /hero-thumb.jpg");
    assert.equal(resizeRes.exitCode, 0);

    const idRes = await shell.exec("identify -format '%m %wx%h' /hero-thumb.jpg");
    assert.equal(idRes.exitCode, 0);
    assert.equal(idRes.stdout, "JPEG 60x40");

    const pdf = PdfDocument.create();
    const page = pdf.addPage({ width: 200, height: 100 });
    page.drawRect({ x: 0, y: 0, width: 200, height: 100, fill: rgb(0.9, 0.2, 0.2) });
    await writeFuseFile(fs, "/slide.pdf", pdf.save());

    const ppmRes = await shell.exec("pdftoppm -png -r 72 /slide.pdf /slide-page && sips -Z 100 /slide-page-1.png --out /slide-100.png && identify -format '%m %wx%h' /slide-100.png");
    assert.equal(ppmRes.exitCode, 0);
    assert.match(ppmRes.stdout, /PNG 100x50$/);
  });
});

it("writes HEIF-family exports through the caller filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = sharp({create: {width: 37, height: 29, channels: 4, background: "red"}}).png().toBufferSync();
  await writeFuseFile(fs, "/input.png", input);
  const shell = new Shell({fs: fs}).use(sipsCommands()).use(imagemagickCommands());
  try {
    for (const format of ["heic", "heif", "avif"]) {
      const path = `/output.${format}`;
      await writeFuseFile(fs, path, Uint8Array.of(42));
      for (const command of [`sips -s format ${format} /input.png --out ${path}`, `magick /input.png ${path}`]) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const image = decodeImage(await readFuseFile(fs, path));
        assert.partialDeepStrictEqual(image, {width: 37, height: 29});
        const pixels = image.data;
        assert.ok(pixels[0]! > 200);
        assert.ok(pixels[1]! < 30);
        assert.ok(pixels[2]! < 30);
      }
    }
  } finally {await shell.dispose();}
});

it("streams Sips mutation through the Shell filesystem without whole-file I/O", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = await sharp({create: {width: 37, height: 29, channels: 4, background: "blue"}}).png().toBuffer();
  await writeFuseFile(fs, "/in.png", bytes);
  const supplied = new Proxy(fs, {get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => {throw new Error("whole-file I/O forbidden");};
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  const shell = new Shell({fs: supplied}).use(sipsCommands()).use({name: "retained-identify", setup(host) {host.commands.register(createIdentifyCommand());}});
  try {
    const result = await shell.exec("sips -r 90 -s format jpeg /in.png --out /out.jpg && identify -format '%m %wx%h' /out.jpg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.endsWith("JPEG 29x37"));
    assert.equal((await sharp(await readFuseFile(fs, "/out.jpg")).metadata()).format, "jpeg");
  } finally {await shell.dispose();}
});
