import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, dictGet, resolvePageFonts } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const samples = ["😀", "Alpha‑Beta", "Résumé: Łódź, İstanbul, naïve, €12.50.", "Отчёт: Привет мир.", "Αναφορά: Καλημέρα κόσμε."];
function document(text: string, properties = "") {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/document.xml": encode(docxDocumentPrefix + `<w:p><w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r></w:p>` + docxDocumentSuffix)
  });
}
async function convert(text: string, properties = "", limits = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), input = document(text, properties), previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  let stderr = "";
  const execute = async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"]),
    signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  return {fs, input, previous, execute, errors: () => stderr};
}
for (const text of samples) for (const properties of ["", "<w:b/>", "<w:i/>", "<w:b/><w:i/>"])
test(`Word PDF embeds drawable selectable Unicode: ${text} ${properties}`, async () => {
  const run = await convert(text, properties);
  assert.equal((await run.execute()).exitCode, 0, run.errors());
  const pdf = PdfDocument.load(await readFuseFile(run.fs, "/input.pdf"));
  // Writer paints body nonbreaking hyphens with the ordinary hyphen glyph.
  const painted = text.replaceAll("‑", "-");
  assert.equal(pdf.extractText().trim(), painted);
  const page = pdf.getPage(0), resources = pdf.cos.resolve(dictGet(page.pageDict, "Resources"));
  assert.equal(resources?.kind, "dict");
  const fonts = resolvePageFonts(pdf.cos, resources?.kind === "dict" ? resources : undefined);
  const embedded = [...fonts.values()].filter(font => font.embeddedTrueType);
  assert.ok(embedded.length, "non-WinAnsi letters require an embedded font, not the Japanese CID fallback");
  for (const character of painted) {
    if (character.codePointAt(0)! < 256 || character === "€") continue;
    assert.ok(embedded.some(font => font.embeddedTrueType!.getGlyphOutline(character.codePointAt(0)!).length > 0), `missing outline for ${character}`);
  }
  assert.deepEqual(await readFuseFile(run.fs, "/input.docx"), run.input);
});
test("Word PDF shapes supported Latin combining accents", async () => {
  const text = "Cafe\u0302", run = await convert(text);
  try {
    assert.equal((await run.execute()).exitCode, 0, run.errors());
    const pdf = PdfDocument.load(await readFuseFile(run.fs, "/input.pdf"));
    assert.equal(pdf.extractText().trim(), text);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Cafê");
    assert.ok(glyphs.every(glyph => glyph.outline?.segments.length));
    assert.deepEqual(await readFuseFile(run.fs, "/input.docx"), run.input);
  } finally { await run.fs.destroy(); }
});
for (const text of ["नमस्ते", "а\u0483", "\u200d", "\u0378", "\u9fff"])
test(`Word PDF refuses unsupported text without replacing source or destination: ${text}`, async () => {
  const run = await convert(text);
  assert.equal((await run.execute()).exitCode, 1);
  assert.match(run.errors(), /E_CAPABILITY.*U\+[0-9A-F]+.*font|E_CAPABILITY.*font.*U\+[0-9A-F]+/);
  assert.deepEqual(await readFuseFile(run.fs, "/input.docx"), run.input);
  assert.deepEqual(await readFuseFile(run.fs, "/input.pdf"), run.previous);
});
test("Unicode font output respects the output budget before replacing a PDF", async () => {
  const run = await convert(samples.join(" "), "", {maxOutputBytes: 2000});
  await assert.rejects(run.execute, /limit/i);
  assert.deepEqual(await readFuseFile(run.fs, "/input.pdf"), run.previous);
});
test("Unicode PDF cancellation preserves source and destination", async () => {
  const controller = new AbortController(); controller.abort(new Error("cancel Unicode PDF"));
  const run = await convert(samples.join(" "), "", {}, controller.signal);
  await assert.rejects(run.execute, /cancel Unicode PDF/);
  assert.deepEqual(await readFuseFile(run.fs, "/input.docx"), run.input);
  assert.deepEqual(await readFuseFile(run.fs, "/input.pdf"), run.previous);
});
