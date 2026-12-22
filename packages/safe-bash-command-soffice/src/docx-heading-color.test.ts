import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import references from "./fixtures/docx-heading-color/reference.json" with {type: "json"};

async function convert(input: Uint8Array, route: "sync" | "async" | "command" | "file") {
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  if (route === "sync" || route === "async") {
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.pdf"]);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 exports. Explicit bold isolates
// heading color; the following ordinary paragraph checks that paint is reset.
for (const route of ["sync", "command", "async", "file"] as const)
for (const reference of references.filter(sample => route === "sync" || route === "command" || sample.input === "Heading1-omitted.docx"))
it(`uses Writer heading color for ${reference.input} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-heading-color/${reference.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);
  const output = await convert(input, route), pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), reference.runs.map(run => run.text).join(""));
  let offset = 0;
  for (const run of reference.runs) {
    const painted = glyphs.slice(offset, offset + run.text.length);
    for (const [index, glyph] of painted.entries()) {
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255)), run.color.map(channel => Math.round(channel * 255)));
      assert.equal(glyph.fontName, run.font);
      assert.equal(glyph.fontSize, run.size);
      assert.ok(Math.abs(glyph.matrix[4] - run.origin[0]! - index * 7.2) < 0.001);
      assert.ok(Math.abs(page.height - glyph.baselineY - run.origin[1]!) < 0.001);
    }
    offset += run.text.length;
  }
  const navigation = await PDFDocument.load(output);
  const root = navigation.catalog.lookup(PDFName.of("Outlines"), PDFDict);
  const heading = root.lookup(PDFName.of("First"), PDFDict);
  assert.equal(heading.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText(), "Heading Sample");
  assert.equal(heading.lookup(PDFName.of("Dest"), PDFArray).get(0), navigation.getPage(0).ref);
  assert.equal(heading.has(PDFName.of("Next")), false);
});
