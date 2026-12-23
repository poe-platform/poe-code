import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";

// Recorded lossless @matbee/libreoffice-converter 2.7.2 PDF samples,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Unused styles/package parts removed;
// original document/story XML, settings, theme and image bytes retained.
const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
const gray = [76, 150, 27, 227];
for (const story of ["body", "header", "footer"]) it(`paints exact DOCX ${story} grayscale pixels, preserving color controls, alpha and layout`, async () => {
  const controls: PdfDisplayList[] = [];
  for (const mode of ["plain", "gray"]) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-picture-grayscale/story-tone-${story}-${mode}.docx`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "/doc.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < 2; page++) {
        const display = pdf.getPage(page).evaluateDisplayList();
        if (mode === "plain") controls.push(display);
        else assert.deepEqual(display.glyphs, controls[page]!.glyphs, "tone preserves text geometry and paint");
        assert.equal(display.images.length, story === "body" && page === 1 ? 0 : 1);
        for (const image of display.images) {
          assert.deepEqual([image.width, image.height], [80, 40]);
          assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
          assert.deepEqual(image.matrix, controls[page]!.images[0]!.matrix);
          const pixels = image.decodedRgba!;
          const opaque = [0, 0, 0, 0];
          let transparent = 0;
          for (let y = 0; y < 40; y++) for (let x = 0; x < 80; x++) {
            const offset = (y * 80 + x) * 4, quadrant = Number(x >= 40) + 2 * Number(y >= 20);
            const hole = x >= 20 && x < 60 && y >= 10 && y < 30;
            assert.equal(pixels[offset + 3], hole ? 0 : 255, `alpha at ${x},${y}`);
            if (hole) {transparent++; continue;}
            opaque[quadrant]!++;
            assert.deepEqual([...pixels.subarray(offset, offset + 3)], mode === "plain" ? colors[quadrant] : [gray[quadrant], gray[quadrant], gray[quadrant]], `RGB at ${x},${y}`);
          }
          assert.deepEqual(opaque, [600, 600, 600, 600]);
          assert.equal(transparent, 800);
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    } finally {await fs.destroy();}
  }
});

it("separates shared color/grayscale story images while retaining ignored blip effects on repeated pages", async () => {
  // Eight blip effect controls recorded as no-ops by the same WASM reference:
  // blur (two radii), clrRepl, hsl (two adjustments), fillOverlay (two blends), tint.
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-picture-grayscale/shared-modes.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  let output: Uint8Array;
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    output = await readFuseFile(fs, "/doc.pdf");
  } finally {await fs.destroy();}
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const images = pdf.getPage(page).evaluateDisplayList().images;
    assert.equal(images.length, 12);
    assert.deepEqual([...images[0]!.decodedRgba!.subarray(0, 4)], [255, 0, 0, 255]);
    assert.deepEqual([...images[1]!.decodedRgba!.subarray(0, 4)], [76, 76, 76, 255]);
    for (const [index, image] of images.entries())
      assert.deepEqual(image.decodedRgba, images[index === 1 || index === 10 ? 1 : 0]!.decodedRgba);
  }
});
