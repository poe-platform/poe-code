import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const style = (id: string, properties: string, base = "", type = "character") => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", properties: string, definitions = "", paragraph = "", text = "MARKER", width = 12240) {
  if (!definitions.includes("<w:docDefaults>")) definitions = '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' + definitions;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${run("Before")}${run(text, properties)}${run("After")}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}">${definitions}</w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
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
  return PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
}
for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const) {
  for (const [name, definitions, paragraph, properties, surrounding, target] of [
    ["plain", "", "", "", false, false],
    ["direct italic", "", "", '<w:i w:val="1"/>', false, true],
    ["direct off", "", "", '<w:i w:val="0"/>', false, false],
    ["implicit italic", "", "", '<w:i/>', false, true],
    ["paragraph basedOn", style("Base", "<w:i/>", "", "paragraph") + style("Note", "", "Base", "paragraph"), '<w:pStyle w:val="Note"/>', "", true, true],
    ["character basedOn", style("Base", "<w:i/>") + style("Target", "", "Base"), "", '<w:rStyle w:val="Target"/>', false, true],
    ["paragraph reset", style("Note", "<w:i/>", "", "paragraph"), '<w:pStyle w:val="Note"/>', '<w:i w:val="0"/>', true, false],
    ["character reset", style("Target", "<w:i/>"), "", '<w:rStyle w:val="Target"/><w:i w:val="false"/>', false, false],
    ["nearest style italic", style("Base", "<w:i/>") + style("Target", "<w:i/>", "Base"), "", '<w:rStyle w:val="Target"/>', false, true],
    ["document defaults reset", '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:i/></w:rPr></w:rPrDefault></w:docDefaults>', "", '<w:i w:val="off"/>', true, false]
  ] as const) it(`${kind} retains ${name} and adjacent faces (${mode})`, async () => {
    const pdf = await convert(fixture(kind, properties, definitions, paragraph), mode);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    const first = text.indexOf("Before");
    assert.ok(first > 0, text);
    assert.deepEqual(glyphs.slice(first - 1).map(glyph => [glyph.unicode, glyph.fontName]),
      [[kind === "footnote" ? "1" : "i", false], ["Before", surrounding], ["MARKER", target], ["After", surrounding]].flatMap(([word, italic]) =>
        Array.from(word as string, char => [char, italic ? "LiberationSans-Italic" : "LiberationSans"])));
    assert.equal(new Set(glyphs.slice(first).map(glyph => glyph.baselineY)).size, 1);
    assert.ok(glyphs[0]!.baselineY > glyphs[first]!.baselineY);
    if (kind === "footnote") assert.ok(glyphs[first]!.baselineY < 80 && glyphs[first]!.baselineY > 72);
  });
  it(`${kind} uses italic serif advances and identical inherited line flow (${mode})`, async () => {
    const geometry = [];
    for (const inherited of [false, true]) {
      const properties = inherited ? '<w:rStyle w:val="Italic"/>' : '<w:i/>';
      const definitions = '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' + style("Italic", "<w:i/>");
      const pdf = await convert(fixture(kind, properties, definitions, "", "MMM MMM MMM MMM MMM MMM MMM ", 4800), mode);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const first = glyphs.findIndex(glyph => glyph.unicode === "M");
      assert.ok(first > 0);
      assert.equal(glyphs[first]!.fontName, "LiberationSerif-Italic");
      // Times-compatible italic M advances 833/1000 em; the roman face advances 889.
      assert.ok(Math.abs(glyphs[first + 1]!.matrix[4] - glyphs[first]!.matrix[4] - 0.833 * 11) < 0.02);
      const note = glyphs.slice(glyphs.findIndex(glyph => glyph.unicode === "B", 1));
      assert.ok(new Set(note.map(glyph => glyph.baselineY)).size >= 3);
      assert.ok(note.every(glyph => glyph.bbox[0] >= 71 && glyph.bbox[2] <= 169));
      assert.ok(note.every(glyph => glyph.baselineY > 72));
      geometry.push(note.map(glyph => [glyph.unicode, glyph.fontName, glyph.matrix]));
    }
    assert.deepEqual(geometry[0], geometry[1]);
  });
}

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["invalid value", "output limit", "cancellation"] as const)
it(`${kind} italic preserves source and existing output on ${failure}`, async () => {
  const input = fixture(kind, failure === "invalid value" ? '<w:i w:val="invalid"/>' : '<w:i/>');
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  let stderr = "";
  const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (failure === "invalid value") {
    assert.equal((await result).exitCode, 1);
    assert.ok(stderr.includes("on/off value"), stderr);
  } else await assert.rejects(async () => result, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
