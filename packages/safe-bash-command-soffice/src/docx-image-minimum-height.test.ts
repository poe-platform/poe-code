import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-image-line-spacing/font12.docx", import.meta.url))));
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const source = decodePngImage([...parts].find(([name]) => name.startsWith("word/media/") && name.endsWith(".png"))![1]);
const close = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) <= 0.1, `${label}: ${actual} vs ${expected}`);

// Recorded @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM 24.8.8,
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1): two 72pt pictures wrap at
// 97.8/169.8 for single and minimum 20pt, 115.8/205.8 for minimum 90pt,
// and 97.8/176.7 for 150%. Following baselines are 263.1/299.1/276.9.
for (const route of ["command", "file"] as const) for (const inherited of [false, true])
  for (const [rule, line, top, pitch, after, imageHeight = 72] of [
    ["auto", 240, 97.8, 72, 263.1], ["auto", 360, 97.8, 78.9, 276.9],
    ["atLeast", 400, 97.8, 72, 263.1], ["atLeast", 1800, 115.8, 90, 299.1],
    // Vary the picture ascent: the minimum expands short lines, never clips tall ones.
    ["atLeast", 1800, 151.8, 90, 299.1, 36], ["atLeast", 1800, 97.8, 108, 335.1, 108]
  ] as const) for (const count of [1, 2]) {
    it(`lays out ${count} ${imageHeight}pt image lines with ${rule} ${line} (${route}, ${inherited ? "inherited" : "direct"})`, async () => {
      const spacing = `<w:spacing w:line="${line}" w:lineRule="${rule}"/>`;
      const document = decode(parts.get("word/document.xml")!).split("<w:p>");
      let pictures = document[2]!;
      if (count === 1) pictures = pictures.slice(0, pictures.indexOf("</w:r>") + 6) + "</w:p>";
      document[2] = `<w:pPr>${inherited ? '<w:pStyle w:val="ImageChild"/>' : spacing}</w:pPr>${pictures}`;
      const inputParts = new Map(parts);
      inputParts.set("word/document.xml", encode(document.join("<w:p>").replaceAll('cy="914400"', `cy="${imageHeight * 12700}"`)));
      if (inherited) inputParts.set("word/styles.xml", encode(decode(parts.get("word/styles.xml")!).replace("</w:styles>",
        `<w:style w:type="paragraph" w:styleId="ImageBase"><w:basedOn w:val="Normal"/><w:pPr>${spacing}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="ImageChild"><w:basedOn w:val="ImageBase"/></w:style></w:styles>`)));
      const input = createStoredZipArchive(Object.fromEntries(inputParts)), fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/doc.docx", input);
        const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
        const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
        const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
        assert.equal(pdf.pageCount, 1);
        const page = pdf.getPage(0), {images, glyphs} = page.evaluateDisplayList();
        assert.equal(images.length, count);
        for (const [index, image] of images.entries()) {
          assert.deepEqual(image.matrix.slice(0, 5), [144, 0, 0, imageHeight, 90]);
          assert.deepEqual(image.decodedRgba, source.data);
          close(page.height - image.matrix[5]! - imageHeight, top + index * pitch, `image ${index} top`);
          if (index) close(images[index - 1]!.matrix[5]! - image.matrix[5]!, pitch, "line pitch");
        }
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Before imageAfter image");
        close(page.height - glyphs[0]!.baselineY, 83.25, "preceding baseline");
        close(page.height - glyphs.find(glyph => glyph.unicode === "A")!.baselineY, after - (2 - count) * pitch, "following baseline");
      } finally {await fs.destroy();}
    });
  }
