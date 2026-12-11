import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const run = (text: string, properties = "") => `<a:r><a:rPr ${properties}/><a:t>${text}</a:t></a:r>`;
const cell = (content: string, defaults = "", list = "") => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle>${list}</a:lstStyle><a:p>${defaults}${content}</a:p></a:txBody></a:tc>`;
function deck(rows: string[], properties = "", styles = "") {
  return createStoredZipArchive({
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:graphicFrame><a:tbl><a:tblPr ${properties}><a:tableStyleId>custom</a:tableStyleId></a:tblPr><a:tblGrid><a:gridCol w="1000000"/><a:gridCol w="1000000"/></a:tblGrid>${rows.map(row => `<a:tr>${row}</a:tr>`).join("")}</a:tbl></p:graphicFrame></p:spTree></p:cSld></p:sld>`),
    "ppt/tableStyles.xml": encode(`<a:tblStyleLst xmlns:a="a"><a:tblStyle styleId="custom">${styles}</a:tblStyle></a:tblStyleLst>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.pptx"]),
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pptx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function weights(glyphs: Awaited<ReturnType<typeof convert>>["glyphs"]) {
  return glyphs.map(glyph => glyph.fontName === "Helvetica-Bold");
}
for (const [fixture, bold] of [["2x2", false], ["bold-all", true]] as const)
  it(`honors every explicit cell weight in the supplied ${fixture} PPTX`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-table-${fixture}.pptx`, import.meta.url)));
    const {glyphs} = await convert(input);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Cell 11Cell 12Cell 21Cell 22");
    assert.deepEqual(weights(glyphs), glyphs.map(() => bold));
    assert.ok(glyphs.every(glyph => glyph.fontSize === 18));
  });

it("preserves mixed bold/plain Unicode runs and their continuous horizontal positions", async () => {
  const {glyphs} = await convert(deck([cell(run(" é", 'b="0"') + run("AV", 'b="true"') + run("z ", 'b="false"'))]));
  assert.equal(glyphs.map(g => g.unicode).join(""), "éAVz");
  assert.deepEqual(weights(glyphs), [false, true, true, false]);
  assert.ok(glyphs.every(g => g.fontSize === 10));
  for (let i = 1; i < glyphs.length; i++) assert.ok(glyphs[i]!.matrix[4] > glyphs[i - 1]!.matrix[4]);
});

it("does not invent a header weight when no bold style is authored", async () => {
  const {glyphs} = await convert(deck([cell(run("A")), cell(run("B"))], 'firstRow="1"'));
  assert.deepEqual(weights(glyphs), [false, false]);
});

it("inherits whole-table and enabled first-row styles, with run overrides in both rows", async () => {
  const styles = '<a:wholeTbl><a:tcTxStyle b="on"/></a:wholeTbl><a:firstRow><a:tcTxStyle b="off"/></a:firstRow>';
  const rows = [cell(run("A") + run("B", 'b="1"')), cell(run("C") + run("D", 'b="0"'))];
  assert.deepEqual(weights((await convert(deck(rows, 'firstRow="true"', styles))).glyphs), [false, true, true, false]);
  assert.deepEqual(weights((await convert(deck(rows, 'firstRow="false"', styles))).glyphs), [true, true, true, false]);
});

it("resolves each paragraph's defaults over cell list and table styles without leaking into the next paragraph", async () => {
  const content = cell(run("A") + run("B", 'b="0"'), '<a:pPr><a:defRPr b="1"/></a:pPr>', '<a:lvl1pPr><a:defRPr b="0"/></a:lvl1pPr>')
    .replace('</a:p></a:txBody>', `</a:p><a:p>${run("C")}</a:p></a:txBody>`);
  const {glyphs} = await convert(deck([content], "", '<a:wholeTbl><a:tcTxStyle b="on"/></a:wholeTbl>'));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABC");
  assert.deepEqual(weights(glyphs), [true, false, false]);
});

for (const [id, expected] of [
  ["{3B4B98B0-60AC-42C2-AFA5-B58CD77FA1E5}", [true, false, false]],
  ["{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}", [false, false, false]]
] as const) it(`inherits predefined table style ${id} without forcing explicit plain text bold`, async () => {
  const input = createStoredZipArchive({
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:graphicFrame><a:tbl><a:tblPr firstRow="1"><a:tableStyleId>${id}</a:tableStyleId></a:tblPr><a:tr>${cell(run("A") + run("B", 'b="0"'))}</a:tr><a:tr>${cell(run("C"))}</a:tr></a:tbl></p:graphicFrame></p:sld>`),
    "ppt/tableStyles.xml": encode('<a:tblStyleLst xmlns:a="a"/>')
  });
  assert.deepEqual(weights((await convert(input)).glyphs), expected);
});

it("resolves row bands, enabled edge columns, and corner overrides", async () => {
  const styles = '<a:wholeTbl><a:tcTxStyle b="off"/></a:wholeTbl><a:band1H><a:tcTxStyle b="on"/></a:band1H>'
    + '<a:firstCol><a:tcTxStyle b="on"/><a:tcStyle><a:fill><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:fill></a:tcStyle></a:firstCol>'
    + '<a:seCell><a:tcTxStyle b="on"/></a:seCell>';
  const {glyphs} = await convert(deck([cell(run("A")) + cell(run("B")), cell(run("C")) + cell(run("D")), cell(run("E")) + cell(run("F", 'b="0"'))], 'bandRow="1" firstCol="1"', styles));
  assert.deepEqual(weights(glyphs), [true, true, true, false, true, false]);
});

for (const failure of ["budget", "cancel"] as const) it(`keeps table source and previous PDF intact on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck([cell(run("A", 'b="1"') + run("B", 'b="0"'))]), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel table conversion"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});

it("resolves inline and relationship-selected default styles independently across tables", async () => {
  const table = (properties: string, label: string) => `<p:graphicFrame><a:tbl><a:tblPr>${properties}</a:tblPr><a:tr>${cell(run(label))}</a:tr></a:tbl></p:graphicFrame>`;
  const input = createStoredZipArchive({
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a">${table('<a:tblStyle><a:wholeTbl><a:tcTxStyle b="off"/></a:wholeTbl></a:tblStyle>', "A")}${table("", "B")}</p:sld>`),
    "ppt/_rels/presentation.xml.rels": encode('<Relationships><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="styles/custom.xml"/></Relationships>'),
    "ppt/styles/custom.xml": encode('<a:tblStyleLst xmlns:a="a" def="custom"><a:tblStyle styleId="custom"><a:wholeTbl><a:tcTxStyle b="on"/></a:wholeTbl></a:tblStyle></a:tblStyleLst>')
  });
  const {glyphs} = await convert(input);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "AB");
  assert.deepEqual(weights(glyphs), [false, true]);
});
