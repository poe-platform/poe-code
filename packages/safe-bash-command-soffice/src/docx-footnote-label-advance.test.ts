import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-footnote-label-advance.json" with {type: "json"};

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function fixture(sample: typeof reference[number]) {
  const numbering = sample.mode === "default" ? "" : `<w:footnotePr><w:numFmt w:val="${sample.mode === "decimal10" ? "decimal" : "lowerRoman"}"/><w:numStart w:val="${sample.mode === "decimal10" ? 10 : 4}"/></w:footnotePr>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${["document", "styles", "footnotes"].map(name => `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name === "document" ? "document.main" : name}+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="${relationships}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["styles", "footnotes"].map(name => `<Relationship Id="${name}" Type="${relationships}/${name}" Target="${name}.xml"/>`).join("")}</Relationships>`,
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/></w:r></w:p><w:sectPr>${numbering}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Note"><w:name w:val="Note"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="${sample.font}" w:hAnsi="${sample.font}"/><w:sz w:val="${sample.size * 2}"/></w:rPr></w:style></w:styles>`,
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="-1" w:type="separator"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id="0" w:type="continuationSeparator"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:pPr><w:pStyle w:val="Note"/></w:pPr><w:r><w:footnoteRef/></w:r><w:r><w:t>tttttttt</w:t></w:r></w:p></w:footnote></w:footnotes>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM glyphs. The six changed
// advances and twelve controls cover complete one- and two-character labels.
for (const route of ["command", "sync", "async", "file"] as const)
for (const sample of route === "command" || route === "sync" ? reference : reference.slice(0, 1))
it(`rounds the completed footnote label: ${sample.font} ${sample.size} ${sample.mode} (${route})`, async () => {
  const input = fixture(sample), original = input.slice(), files = new Map([["/input.docx", input]]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const retained = route === "command" || route === "file";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.length, sample.glyphs.length);
    for (const [index, glyph] of glyphs.entries()) {
      const [text, font, size, x, y] = sample.glyphs[index]!;
      assert.equal(glyph.unicode, text);
      assert.equal(glyph.fontName.split("+").at(-1), font);
      assert.equal(glyph.fontSize, size);
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], [0, 0, 0]);
      assert.ok(Math.abs(glyph.matrix[4] - (x as number)) < 0.0001, `glyph ${index} x: ${glyph.matrix[4]}, expected ${x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - (y as number)) < 0.0001);
    }
  } finally {await fs.destroy();}
});
