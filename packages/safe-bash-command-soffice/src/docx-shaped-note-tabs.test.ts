import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    if (route === "command" || route === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
    return glyphs;
  } finally {await fs.destroy();}
}


function document(kind: "footnote" | "endnote", direction: "ltr" | "rtl", text: string, stop?: number, alignment = "left", indent = "") {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${w}><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`,
    // This stop matrix uses a half-inch fallback; omitted settings use 709 twips.
    "word/settings.xml": `<w:settings ${w}><w:defaultTabStop w:val="720"/></w:settings>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${w}><w:${kind} w:id="1"><w:p><w:pPr><w:jc w:val="${alignment}"/>${indent}<w:bidi w:val="${direction === "rtl" ? 1 : 0}"/>${stop ? `<w:tabs><w:tab w:val="left" w:pos="${stop * 20}"/></w:tabs>` : ""}</w:pPr><w:r><w:${kind}Ref/>${stop === undefined ? "" : "<w:tab/>"}<w:t>${text.replaceAll("\t", "</w:t><w:tab/><w:t>").replaceAll("\n", "</w:t><w:br/><w:t>")}</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

// The recorded LibreOffice WASM 2.7.2 matrix moves each following glyph by
// the stop delta (negative for RTL), without painting a tab glyph.
for (const route of ["sync", "file", "async", "command"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const direction of ["ltr", "rtl"] as const)
for (const text of ["A", "א"]) {
  if ((route === "async" || route === "command") && (kind !== "footnote" || direction !== "rtl" || text !== "A")) continue;
  test(`shaped note stops and no-tab control (${route}, ${kind}, ${direction}, ${text})`, async () => {
    const plain = await convert(document(kind, direction, text), route);
    assert.equal(plain.filter(g => g.unicode === text).length, 1);
    let origin = 0;
    for (const stop of [18, 0, 36, 72, 144]) {
      const glyphs = await convert(document(kind, direction, text, stop), route);
      assert.deepEqual(glyphs.map(g => g.unicode), plain.map(g => g.unicode));
      const after = glyphs.find(g => g.unicode === text)!;
      if (stop === 18) origin = after.matrix[4];
      const expected = origin + ((stop || 36) - 18) * (direction === "rtl" ? -1 : 1);
      assert.ok(Math.abs(after.matrix[4] - expected) < 0.01, `${after.matrix[4]} vs ${expected}`);
      assert.equal(after.baselineY, plain.find(g => g.unicode === text)!.baselineY);
    }
  });
}

for (const route of ["sync", "file"] as const) {
  test(`multibyte shaped tabs reset after line breaks and honor indents (${route})`, async () => {
    const glyphs = await convert(document("footnote", "ltr", "א\tB\nא\tC", 72, "left", '<w:ind w:left="360" w:firstLine="360"/>'), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Body11אBאC");
    const b = glyphs.slice(5).find(g => g.unicode === "B")!, c = glyphs.find(g => g.unicode === "C")!;
    assert.ok(Math.abs(b.matrix[4] - 198.1) < 0.01);
    assert.ok(Math.abs(c.matrix[4] - 162.1) < 0.01);
    assert.ok(c.baselineY < b.baselineY);
  });
  for (const alignment of ["left", "center", "right"])
  test(`shaped tab width participates in paragraph ${alignment} alignment (${route})`, async () => {
    const glyphs = await convert(document("footnote", "ltr", "א", 144, alignment), route);
    // Native LibreOffice aligns the laid-out portions. A fallback glyph's
    // painted advance is not the logical right edge used for alignment.
    const note = glyphs.slice(5);
    assert.deepEqual(note.map(g => g.unicode), ["1", "א"]);
    const origins = {left: 90.1, center: 230.1, right: 370.1};
    assert.ok(Math.abs(note[0]!.matrix[4] - origins[alignment as keyof typeof origins]) < 0.025);
  });
  test(`shaped tabs wrap within the footnote column (${route})`, async () => {
    const glyphs = await convert(document("footnote", "ltr", "א\t" + "word ".repeat(30) + "End\nא\tC", 72, "left", '<w:ind w:left="360" w:firstLine="360"/>'), route);
    assert.equal(glyphs.filter(g => g.unicode === "\t").length, 0);
    const note = glyphs.slice(5);
    assert.ok(new Set(note.map(g => g.baselineY)).size > 2);
    assert.ok(note.every(g => g.matrix[4] >= 108 && g.matrix[4] + g.advanceWidth <= 522.2));
    assert.ok(Math.abs(note.at(-1)!.matrix[4] - 162.1) < 0.01);
  });
}
