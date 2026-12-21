import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr><w:kern w:val="0"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
const style = (id: string, properties: string, base = "", type = "character") => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", properties: string, definitions = "", paragraph = "") {
  if (!definitions.includes("<w:docDefaults>")) definitions = '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' + definitions;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${run("Before")}${run("MARKER", properties)}${run("After")}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}">${definitions}</w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const [name, definitions, paragraph, properties, surrounding, target] of [
  ["plain", "", "", "", false, false],
  ["direct bold", "", "", '<w:b w:val="1"/>', false, true],
  ["direct off", "", "", '<w:b w:val="0"/>', false, false],
  ["implicit bold", "", "", '<w:b/>', false, true],
  ["paragraph basedOn", style("Base", "<w:b/>", "", "paragraph") + style("Note", "", "Base", "paragraph"), '<w:pStyle w:val="Note"/>', "", true, true],
  ["character basedOn", style("Base", "<w:b/>") + style("Target", "", "Base"), "", '<w:rStyle w:val="Target"/>', false, true],
  ["paragraph reset", style("Note", "<w:b/>", "", "paragraph"), '<w:pStyle w:val="Note"/>', '<w:b w:val="0"/>', true, false],
  ["character reset", style("Target", "<w:b/>"), "", '<w:rStyle w:val="Target"/><w:b w:val="false"/>', false, false],
  ["nearest style bold", style("Base", "<w:b/>") + style("Target", "<w:b/>", "Base"), "", '<w:rStyle w:val="Target"/>', false, true],
  ["document defaults reset", '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:b/></w:rPr></w:rPrDefault></w:docDefaults>', "", '<w:b w:val="off"/>', true, false]
] as const) it(`${kind} retains ${name} without changing adjacent runs (${mode})`, async () => {
  const input = fixture(kind, properties, definitions, paragraph);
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
  const glyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
  const text = glyphs.map(glyph => glyph.unicode).join("");
  const first = text.indexOf("Before"), marker = text.indexOf("MARKER"), after = text.indexOf("After");
  assert.ok(first > 0 && marker > first && after > marker, text);
  assert.deepEqual(glyphs.slice(first).map(glyph => [glyph.unicode, glyph.fontName]),
    [["Before", surrounding], ["MARKER", target], ["After", surrounding]].flatMap(([word, bold]) =>
      Array.from(word as string, char => [char, bold ? "LiberationSans-Bold" : "LiberationSans"])));
  assert.equal(glyphs[first - 1]!.fontName, "LiberationSans", "the note label stays regular without a dedicated bold note character style");
  // Arial-compatible advances for MARKER at 11pt. PDF widths use 1/1000 em;
  // the following portion accumulates Writer's per-glyph 1/60pt rounding.
  const widths = target ? [833, 722, 722, 722, 667, 722] : [833, 667, 722, 667, 667, 722];
  for (let index = 0; index < widths.length; index++)
    assert.ok(Math.abs(glyphs[marker + index]!.advanceWidth - widths[index]! * 0.011) < 0.02,
      "the selected face determines glyph advances");
  assert.ok(Math.abs(glyphs[after]!.matrix[4] - glyphs[marker]!.matrix[4] - widths.reduce((sum, width) => sum + width * 0.011, 0)) < widths.length / 60,
    "the following run starts after the marker's rounded advances");
});

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["invalid value", "output limit", "cancellation"] as const)
it(`${kind} bold preserves source and existing output on ${failure}`, async () => {
  const input = fixture(kind, failure === "invalid value" ? '<w:b w:val="invalid"/>' : '<w:b/>');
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
