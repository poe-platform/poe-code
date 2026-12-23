import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommands, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const reset = '<w:b w:val="false"/><w:i w:val="false"/>';
const document = (plain = false) => {
  const cell = (content: string) => `<w:tc><w:p>${content}</w:p></w:tc>`;
  const emphasis = (properties: string) => plain ? reset : properties;
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    `<w:p>${run("Before ")}${run("Target", "<w:b/>")}${run(" After")}</w:p>` +
    `<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>` +
    `<w:tr>${cell(run("First Alpha", reset))}${cell(run("First Beta", reset))}</w:tr>` +
    `<w:tr>${cell(run("Second Alpha", emphasis("<w:b/>")))}${cell(run("Second Beta", emphasis("<w:i/>")))}</w:tr>` +
    `<w:tr>${cell(run("  café ") + run("Bold", emphasis("<w:b/>")) + run(" Reset ", reset) + run("Both", emphasis("<w:b/><w:i/>")) + run(" End  "))}${cell(run("Last"))}</w:tr>` +
    `</w:tbl><w:p>${run("After table")}</w:p></w:body></w:document>`)});
};

for (const route of ["sync", "bytes", "file", "soffice", "libreoffice"] as const)
for (const plain of [false, true]) it(`preserves table run fonts, false overrides and paragraph controls (${route}, plain=${plain})`, async () => {
  const input = document(plain), original = input.slice(), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--convert-to", "pdf", "/doc.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommands().find(command => command.name === route)!.execute({command: route, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 1);
    const expected = [
      ["Before ", "LiberationSans"], ["Target", "LiberationSans-Bold"], [" After", "LiberationSans"],
      ["First AlphaFirst Beta", "LiberationSans"], ["Second Alpha", plain ? "LiberationSans" : "LiberationSans-Bold"],
      ["Second Beta", plain ? "LiberationSans" : "LiberationSans-Italic"], ["café ", "LiberationSans"],
      ["Bold", plain ? "LiberationSans" : "LiberationSans-Bold"], [" Reset ", "LiberationSans"],
      ["Both", plain ? "LiberationSans" : "LiberationSans-BoldItalic"], [" EndLastAfter table", "LiberationSans"]
    ];
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.flatMap(glyph => Array.from(glyph.unicode).filter(character => character.trim()).map(character => [character, glyph.fontName])),
      expected.flatMap(([text, font]) => Array.from(text!).filter(character => character.trim()).map(character => [character, font])));
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
  } finally { await fs.destroy(); }
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps styled table conversion atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommands(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {})[0]!;
    await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const route of ["sync", "bytes"] as const) it(`preserves explicit false overrides of inherited table emphasis (${route})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const contents = [
    ...["false", "0", "off"].map(value => run("Reset", `<w:b w:val="${value}"/><w:i w:val="${value}"/>`)),
    run("Bold", '<w:i w:val="false"/>'), run("Italic", '<w:b w:val="false"/>'), run("Both")
  ].join("");
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${w}"><w:body><w:tbl><w:tr><w:tc><w:p>${contents}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:b/><w:i/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`)
  });
  const files = new Map([["/doc.docx", input]]), args = ["--convert-to", "pdf", "/doc.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList().glyphs.flatMap(glyph => Array.from(glyph.unicode, character => [character, glyph.fontName])),
    [["ResetResetReset", "LiberationSans"], ["Bold", "LiberationSans-Bold"], ["Italic", "LiberationSans-Italic"], ["Both", "LiberationSans-BoldItalic"]]
      .flatMap(([text, font]) => Array.from(text!, character => [character, font])));
  assert.deepEqual(files.get("/doc.docx"), input);
});
