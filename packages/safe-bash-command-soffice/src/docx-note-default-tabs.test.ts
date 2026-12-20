import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { DocxStoryLines } from "./docx-stories.js";

type Setting = "absent" | "empty" | "709" | "720" | "1440";
function document(kind: "footnote" | "endnote", setting: Setting, explicit = false) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const parts: Record<string, string> = {
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p>${explicit ? '<w:pPr><w:tabs><w:tab w:val="left" w:pos="2520"/></w:tabs></w:pPr>' : ""}<w:r><w:${kind}Ref/></w:r><w:r><w:t>Before</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:color w:val="0000FF"/></w:rPr><w:t>MARKER</w:t><w:tab/><w:t>AFTER</w:t></w:r><w:r><w:t>End</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles ${ns}><w:style w:type="character" w:styleId="Underlined"><w:name w:val="Underlined"/><w:rPr><w:u w:val="single"/></w:rPr></w:style></w:styles>`,
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[["document", "document.main"], ["styles", "styles"], [kind + "s", kind + "s"], ...(setting === "absent" ? [] : [["settings", "settings"]])].map(([name, type]) => `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`).join("")}</Types>`,
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["styles", kind + "s", ...(setting === "absent" ? [] : ["settings"])].map(name => `<Relationship Id="${name}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${name}" Target="${name}.xml"/>`).join("")}</Relationships>`
  };
  if (setting !== "absent") parts["word/settings.xml"] = `<w:settings ${ns}>${setting === "empty" ? "" : `<w:defaultTabStop w:val="${setting}"/>`}</w:settings>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded actual Matbee 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Only tab origins are
// reference expectations: note-label and whole-note paint residuals are separate.
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`uses the resolved document tab interval in ${kind}s (${route})`, async () => {
  const control = await convert(document(kind, "empty"), route);
  const marker = kind === "footnote" ? "1" : "i";
  for (const [setting, after] of [["709", 178.45], ["1440", 216.1], ["empty", 180.1], ["720", 180.1], ["absent", 178.45]] as const) {
    const page = setting === "empty" ? control : await convert(document(kind, setting), route);
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), `Body${marker}${marker}BeforeMARKERAFTEREnd`);
    assert.ok(Math.abs(page.glyphs[18]!.matrix[4] - after) < 0.002, `${setting}: AFTER ${page.glyphs[18]!.matrix[4]} vs ${after}`);
    assert.deepEqual(page.glyphs.slice(0, 18), control.glyphs.slice(0, 18), "all glyphs before the tab, including labels, stay fixed");
    assert.deepEqual(page.paths, control.paths, "separator and other paint stay fixed");
    for (const [index, glyph] of page.glyphs.entries()) {
      const before = control.glyphs[index]!;
      assert.equal(glyph.baselineY, before.baselineY);
      assert.equal(glyph.fontSize, before.fontSize);
      assert.ok(Math.abs(glyph.advanceWidth - before.advanceWidth) < 1e-9);
      assert.equal(glyph.fontName, before.fontName);
      if (index >= 18) assert.ok(Math.abs(glyph.matrix[4] - before.matrix[4] - (after - 180.1)) < 0.002, "following glyph advances stay fixed");
    }
  }
  const explicit = await convert(document(kind, "1440", true), route);
  assert.ok(Math.abs(explicit.glyphs[18]!.matrix[4] - 198.1) < 0.002, "explicit stop wins over the document interval");
});

for (const route of ["file", "async"] as const)
it(`passes the note default interval through the ${route} API`, async () => {
  const page = await convert(document("footnote", "1440"), route);
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "Body11BeforeMARKERAFTEREnd");
  assert.ok(Math.abs(page.glyphs[18]!.matrix[4] - 216.1) < 0.002);
});

it("applies the same interval to unshaped and shaped story tabs within existing bounds", () => {
  for (const interval of [709 / 20, 72]) for (const shaped of [false, true]) {
    const lines = new DocxStoryLines(144, 100);
    lines.defaultTabStop = interval;
    if (shaped) {
      lines.addParagraphText("Aאב\tB", {fontFamily: "Arial", size: 12});
      lines.endParagraph(new AbortController().signal);
      assert.equal(lines.lines[0]!.bidiSpan!.tabPositions[0]![1], interval);
    } else {
      lines.add("A"); lines.tab({underline: true, underlineTab: true}); lines.add("B"); lines.endLine();
      assert.equal(lines.lines[0]!.runs.at(-1)!.x, interval);
    }
    const bounded = new DocxStoryLines(144, 100);
    bounded.defaultTabStop = interval;
    bounded.add("\t".repeat(1000), {underline: true, underlineTab: true}); bounded.endLine();
    assert.equal(bounded.lines[0]!.runs.length, Math.ceil(144 / interval));
  }
});
