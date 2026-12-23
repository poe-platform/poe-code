import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: Courier New 12pt, 85pt frame.
// The target repeats around a paragraph that resets the right indent.
const expected = ["Keep", "Alpha-Beta", "Reset", "Keep", "Alpha-Beta"];
const encode = (text: string) => new TextEncoder().encode(text);
function fixture(kind: "footnote" | "endnote" | "body", element: boolean, split: boolean, hyphen = "‑") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string, bold = false) => `<w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/><w:color w:val="3466A3"/>${bold ? "<w:b/>" : ""}</w:rPr>${text}</w:r>`;
  const text = (value: string) => `<w:t xml:space="preserve">${value}</w:t>`;
  const dash = element ? "<w:noBreakHyphen/>" : text(hyphen);
  const phrase = split ? run(text("Keep Alpha")) + run(dash, true) + run(text("Beta")) : run(element ? text("Keep Alpha") + dash + text("Beta") : text(`Keep Alpha${hyphen}Beta`));
  const paragraph = `<w:p><w:pPr><w:ind w:right="8380"/></w:pPr>${phrase}</w:p>`;
  const content = paragraph + `<w:p>${run(text("Reset"))}</w:p>` + paragraph;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/document.xml": `<w:document ${ns}><w:body>${kind === "body" ? content : `<w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1800" w:bottom="1800"/></w:sectPr></w:body></w:document>`,
    ...(kind === "body" ? {} : {
      "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
      [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/><w:t>Note</w:t></w:r></w:p>${content}</w:${kind}></w:${kind}s>`
    })
  }).map(([name, xml]) => [name, encode(xml)])));
}
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let bytes: Uint8Array;
    if (route === "sync") {
      const files = new Map([["/input.docx", input]]);
      const result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.docx"), original);
      bytes = files.get("/input.pdf")!;
    } else {
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      bytes = await readFuseFile(fs, "/input.pdf");
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    const lines = new Map<number, string>();
    for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) {
      if (Math.round(glyph.color.r * 255) !== 52) continue;
      lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    }
    return [...lines.values()].map(line => line.trim());
  } finally {await fs.destroy();}
}
for (const route of ["command", "sync"] as const) for (const element of [false, true]) for (const split of [false, true])
it(`keeps footnote nonbreaking words together (${route}, element=${element}, split=${split})`, async () => {
  assert.deepEqual(await convert(fixture("footnote", element, split), route), expected);
});
for (const kind of ["body", "endnote"] as const)
it(`preserves ${kind} nonbreaking wrap`, async () => {
  assert.deepEqual(await convert(fixture(kind, true, false), "command"), expected);
});
it("retains ordinary footnote hyphen break opportunities", async () => {
  assert.deepEqual(await convert(fixture("footnote", false, false, "-"), "command"), ["Keep Alpha-", "Beta", "Reset", "Keep Alpha-", "Beta"]);
});
