import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function fixture(kind: "body" | "header" | "footer", font: string, firstLine: number) {
  const paragraph = (text: string, indent: number, family = font, color = "3466A3") => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="${indent}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="24"/><w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const target = paragraph("Alpha beta gamma delta epsilon zeta eta theta.", firstLine);
  const content = target + paragraph("Reset", 0) + target;
  const tag = kind === "header" ? "hdr" : "ftr";
  const entries: Record<string, string> = {
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${kind === "body" ? content : paragraph("Body before", 0, "Courier New", "000000") + paragraph("Body after", 0, "Courier New", "000000")}<w:sectPr>${kind === "body" ? "" : `<w:${kind}Reference w:type="default" r:id="story"/>`}<w:pgSz w:w="6000" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="3600" w:bottom="3600" w:header="360" w:footer="360"/></w:sectPr></w:body></w:document>`
  };
  if (kind !== "body") {
    entries["word/_rels/document.xml.rels"] = `<Relationships><Relationship Id="story" Type="${r}/${kind}" Target="${kind}.xml"/></Relationships>`;
    entries[`word/${kind}.xml`] = `<w:${tag} xmlns:w="${w}">${content}</w:${tag}>`;
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM results for
// story-indent-geometry-{body,header,footer}-{font}-{first,zero}.
// Reference wrapper: b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// First lines start at 90.1pt; continuations and Reset start at 54.1pt.
const references = [
  {font: "Courier New", first: ["Alpha beta gamma", "delta epsilon zeta eta", "theta."], zero: ["Alpha beta gamma delta", "epsilon zeta eta theta."]},
  {font: "Arial", first: ["Alpha beta gamma delta", "epsilon zeta eta theta."], zero: ["Alpha beta gamma delta epsilon", "zeta eta theta."]},
  {font: "Times New Roman", first: ["Alpha beta gamma delta epsilon", "zeta eta theta."], zero: ["Alpha beta gamma delta epsilon zeta", "eta theta."]}
];
for (const kind of ["body", "header", "footer"] as const)
for (const {font, first, zero} of references)
for (const indent of [0, 720])
it(`matches recorded ${kind} ${font} first-line indent ${indent} and paragraph resets`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(kind, font, indent), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const target = glyphs.filter(glyph => glyph.color.b > glyph.color.r);
    const lines = [...new Set(target.map(glyph => glyph.baselineY))].map(y => {
      const line = target.filter(glyph => glyph.baselineY === y);
      return {text: line.map(glyph => glyph.unicode).join("").trimEnd(), x: line[0]!.matrix[4]};
    });
    const paragraph = (indent ? first : zero).map((text, index) => ({text, x: indent && index === 0 ? 90.1 : 54.1}));
    const expected = [...paragraph, {text: "Reset", x: 54.1}, ...paragraph];
    assert.deepEqual(lines.map(line => line.text), expected.map(line => line.text));
    for (const [index, line] of lines.entries()) assert.ok(Math.abs(line.x - expected[index]!.x) <= 0.11, `${line.text}: x=${line.x}`);
    if (kind !== "body") {
      const body = glyphs.filter(glyph => glyph.color.b === 0);
      assert.equal(body.map(glyph => glyph.unicode).join(""), "Body beforeBody after");
      assert.deepEqual([...new Set(body.map(glyph => glyph.baselineY))], [602, 588.4]);
    }
  } finally {await fs.destroy();}
});
