import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, type PdfDisplayList} from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

for (const fit of [false, true]) it(`prints the original FormatKM font sizes with buffered/retained parity (fit=${fit})`, async () => {
  let input: Uint8Array = new Uint8Array(await readFile(new URL("../../safe-bash-command-ssconvert/src/fixtures/xlsx-font-points/FormatKM.xlsx", import.meta.url)));
  if (fit) {
    const entries = readZipArchiveEntries(input), path = "xl/worksheets/sheet1.xml";
    const xml = new TextDecoder().decode(entries.get(path));
    entries.set(path, new TextEncoder().encode(xml
      .replace('<dimension ', '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ')
      .replace('<pageSetup ', '<pageSetup fitToWidth="1" fitToHeight="0" ')));
    input = createStoredZipArchive(Object.fromEntries(entries));
  }
  let reference: PdfDisplayList[] | undefined;
  for (const route of ["async", "file"]) {
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
    let output: Uint8Array;
    if (route === "file") {
      const filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/input.xlsx", input);
      let stderr = "";
      const result = await runSofficeFileCli(args, {filesystem:filesystem, stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      output = await readFuseFile(filesystem, "/out/input.pdf");
      assert.deepEqual(await readFuseFile(filesystem, "/input.xlsx"), input);
    } else {
      const files = new Map([["/input.xlsx", input]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/out/input.pdf")!;
      assert.deepEqual(files.get("/input.xlsx"), input);
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, fit ? 1 : 2, route);
    const pages = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
    const glyphs = pages.flatMap(page => page.glyphs);
    assert.ok(glyphs.length > 300);
    for (const glyph of glyphs) {
      const scale = Math.hypot(glyph.matrix[2], glyph.matrix[3]);
      assert.ok(Math.abs(glyph.fontSize / scale - 11) < 1e-8, `${route}: font ${glyph.fontSize}, page scale ${scale}`);
      if (fit) assert.ok(scale > 0 && scale < 1, "fit-to-page must reduce the complete page");
      else assert.equal(scale, 1);
    }
    if (reference) assert.deepEqual(pages, reference, route);
    reference = pages;
  }
});
