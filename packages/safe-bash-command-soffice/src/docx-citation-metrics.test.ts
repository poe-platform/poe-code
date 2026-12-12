import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, size = 12) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function fixture(body: string, normal: number, kind?: "footnote" | "endnote") {
  const parts: Record<string, string> = {
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="${normal * 2}"/></w:rPr></w:style></w:styles>`
  };
  if (kind) {
    parts["word/_rels/document.xml.rels"] = `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`;
    parts[`word/${kind}s.xml`] = `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t>${kind.toUpperCase()} MARKER</w:t></w:r></w:p></w:${kind}></w:${kind}s>`;
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}
async function convert(input: Uint8Array, mode: "command" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}
function close(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) <= 0.1, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0 geometry (@matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1). Coordinates below are from the page top.
for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const [name, normal, reference, first, second, painted, rise, footAdvance, endAdvance, endnote] of [
  ["inherited 12pt", 12, undefined, 83.25, 109.10, 7, 4.75, 3.85, 1.55, 136.70],
  ["inherited 20pt", 20, undefined, 90.75, 119.70, 11.6, 7.85, 6.45, 2.60, 164],
  ["direct 12pt overrides Normal20", 20, 12, 83.25, 109.10, 7, 4.75, 3.85, 1.55, 153.40],
  ["direct 20pt", 12, 20, 90.75, 119.70, 11.6, 7.85, 6.45, 2.60, 147.30],
  ["direct 28pt", 12, 28, 98.25, 130.25, 16.2, 10.95, 9, 3.60, 157.85],
  ["no reference with Normal20", 20, 0, 83.25, 109.10, 0, 0, 0, 0, 0]
] as const) it(`${kind} citation reserves ${name} line metrics (${mode})`, async () => {
  const citation = reference === 0 ? "" : `<w:r><w:rPr>${reference === undefined ? "" : `<w:sz w:val="${reference * 2}"/>`}</w:rPr><w:${kind}Reference w:id="1"/></w:r>`;
  const glyphs = await convert(fixture(`<w:p>${run("Before ")}${citation}${run("after.")}</w:p><w:p>${run("Second body paragraph.")}</w:p>`, normal, kind), mode);
  const text = glyphs.map(g => g.unicode).join("");
  const label = kind === "footnote" ? "1" : "i";
  assert.equal(text, `Before ${reference === 0 ? "" : label}after.Second body paragraph.${reference === 0 ? "" : label + kind.toUpperCase() + " MARKER"}`);
  close(792 - glyphs[0]!.baselineY, first, "first body baseline");
  close(792 - glyphs[text.indexOf("Second")]!.baselineY, second, "following body baseline");
  if (reference === 0) return;
  const ref = glyphs[7]!, after = glyphs[8]!;
  close(ref.fontSize, painted, "painted superscript size");
  close(ref.baselineY - glyphs[0]!.baselineY, rise, "superscript rise");
  close(after.matrix[4]! - ref.matrix[4]!, kind === "footnote" ? footAdvance : endAdvance, "citation advance");
  close(ref.matrix[4]! - glyphs[0]!.matrix[4]!, 38.7, "preceding text advance");
  close(after.baselineY, glyphs[0]!.baselineY, "adjacent baseline");
  const note = glyphs[text.indexOf(kind.toUpperCase())]!;
  close(note.fontSize, normal, "note text size");
  close(792 - note.baselineY, kind === "footnote" ? normal === 20 ? 715.75 : 717.45 : endnote, "note baseline");
});

for (const mode of ["command", "sync"] as const)
for (const [normal, mark, size] of [[8, 0, 12], [12, 0, 12], [20, 0, 12], [28, 0, 12], [12, 8, 12], [12, 20, 12], [20, 12, 12], [20, 0, 20]])
it(`ordinary paragraph uses run ${size}pt with Normal${normal} and paragraph mark ${mark} (${mode})`, async () => {
  const paragraph = mark ? `<w:pPr><w:rPr><w:sz w:val="${mark! * 2}"/></w:rPr></w:pPr>` : "";
  const glyphs = await convert(fixture(["ALPHA", "BETA"].map(text => `<w:p>${paragraph}${run(text, size)}</w:p>`).join(""), normal!), mode);
  assert.equal(glyphs.map(g => g.unicode).join(""), "ALPHABETA");
  close(792 - glyphs[0]!.baselineY, size === 20 ? 90.75 : 83.25, "first baseline");
  close(792 - glyphs[5]!.baselineY, size === 20 ? 127.20 : 109.10, "second baseline");
});
