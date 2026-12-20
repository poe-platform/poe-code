import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const fixture = (properties: string, text = 'Marker</w:t><w:br/><w:t>Marker', styles = "") => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr><w:t>${text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
});
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

for (const rtl of [false, true]) for (const [name, indent, first, rest] of [
  ["none", "", 0, 0],
  ["zero", 'w:left="0"', 0, 0],
  ["start", 'w:left="1440"', 72, 72],
  ["end control", 'w:right="1440"', 0, 0],
  ["first line", 'w:firstLine="720"', 36, 0],
  ["hanging", 'w:left="1440" w:hanging="720"', 36, 72],
  ["hanging precedence", 'w:left="1440" w:firstLine="360" w:hanging="720"', 36, 72],
  ["negative start", 'w:left="-720"', -36, -36]
] as const) test(`DOCX ${rtl ? "RTL" : "LTR"} ${name} indentation starts at the paragraph edge`, async () => {
  const direction = rtl ? "<w:bidi/>" : "";
  const control = await convert(fixture(direction));
  const actual = await convert(fixture(`${direction}<w:ind ${indent}/>`));
  const before = control.getPage(0).evaluateDisplayList().glyphs;
  const after = actual.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(actual.pageCount, 1);
  assert.equal(after.map(g => g.unicode).join(""), "MarkerMarker");
  for (let index = 0; index < after.length; index++) {
    const delta = (index < 6 ? first : rest) * (rtl ? -1 : 1);
    assert.ok(Math.abs(after[index]!.matrix[4] - before[index]!.matrix[4] - delta) < 0.002);
    assert.equal(after[index]!.baselineY, before[index]!.baselineY);
  }
});

for (const rtl of [false, true]) for (const alignment of ["left", "center", "right"])
test(`DOCX ${alignment} alignment is independent of ${rtl ? "RTL" : "LTR"} start indentation`, async () => {
  const properties = `${rtl ? "<w:bidi/>" : ""}<w:jc w:val="${alignment}"/>`;
  const control = await convert(fixture(properties));
  const actual = await convert(fixture(properties + '<w:ind w:left="1440" w:firstLine="720"/>'));
  const before = control.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode === "M");
  const after = actual.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode === "M");
  const factor = alignment === "center" ? 0.5 : (alignment === "right") !== rtl ? 0 : 1;
  for (let i = 0; i < 2; i++) {
    assert.ok(Math.abs(after[i]!.matrix[4] - before[i]!.matrix[4] - (i ? 72 : 108) * (factor - Number(rtl))) < 0.002);
    assert.equal(after[i]!.baselineY, before[i]!.baselineY);
  }
});

const base = '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:bidi/><w:ind w:left="1440"/></w:pPr></w:style>';
for (const [name, styles, properties, first, rest, rtl] of [
  ["default style", '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:pPr><w:bidi/><w:ind w:left="1440"/></w:pPr></w:style>', "", 72, 72, true],
  ["document defaults", '<w:docDefaults><w:pPrDefault><w:pPr><w:bidi/><w:ind w:left="1440"/></w:pPr></w:pPrDefault></w:docDefaults>', "", 72, 72, true],
  ["style chain", base + '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/><w:pPr><w:ind w:firstLine="360"/></w:pPr></w:style>', '<w:pStyle w:val="Child"/>', 90, 72, true],
  ["direct hanging", base, '<w:pStyle w:val="Base"/><w:ind w:hanging="360"/>', 54, 72, true],
  ["direct zero", base, '<w:pStyle w:val="Base"/><w:ind w:left="0"/>', 0, 0, true],
  ["direct LTR override", base, '<w:pStyle w:val="Base"/><w:bidi w:val="0"/>', 72, 72, false]
] as const) test(`DOCX indentation follows inherited direction with ${name}`, async () => {
  const control = await convert(fixture(rtl ? "<w:bidi/>" : ""));
  const actual = await convert(fixture(properties, undefined, styles));
  const before = control.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode === "M");
  const after = actual.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode === "M");
  for (let i = 0; i < 2; i++) assert.ok(Math.abs(after[i]!.matrix[4] - before[i]!.matrix[4] - (i ? rest : first) * (rtl ? -1 : 1)) < 0.002);
});

for (const hanging of [false, true]) test(`wrapped RTL paragraphs keep ${hanging ? "hanging" : "first-line"} indentation inside the text box`, async () => {
  const text = "Marker ".repeat(60).trim();
  const pdf = await convert(fixture(`<w:bidi/><w:ind w:left="1440" w:${hanging ? "hanging" : "firstLine"}="720"/>`, text));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.ok(baselines.length > 3);
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), text.split(" ").join(""));
  for (const [index, baseline] of baselines.entries()) {
    const line = glyphs.filter(g => g.baselineY === baseline);
    // Inclusive alignment adds a twip; Latin RTL paint subtracts 0.1pt.
    // Shaped width rounding can move the painted edge by half a twip.
    const right = 522 - 72 - (index ? 0 : hanging ? -36 : 36) - 0.05;
    assert.ok(Math.abs(Math.max(...line.map(g => g.matrix[4] + g.advanceWidth)) - right) < 0.0251, `right edge ${Math.max(...line.map(g => g.matrix[4] + g.advanceWidth))}, expected ${right}`);
    assert.ok(line.every(g => g.matrix[4] >= 90 - 0.002));
  }
});

test("RTL continuation keeps its start indent across an explicit page break", async () => {
  const pdf = await convert(fixture('<w:bidi/><w:ind w:left="1440" w:firstLine="720"/>', 'Marker</w:t><w:br w:type="page"/><w:t>Marker'));
  assert.equal(pdf.pageCount, 2);
  for (const [index, page] of pdf.getPages().entries()) {
    const glyphs = page.evaluateDisplayList().glyphs;
    assert.ok(Math.abs(Math.max(...glyphs.map(g => g.matrix[4] + g.advanceWidth)) - (522 - 72 - (index ? 0 : 36) - 0.05)) < 0.0251, `page ${index} edge ${Math.max(...glyphs.map(g => g.matrix[4] + g.advanceWidth))}`);
  }
});

for (const failure of ["no width", "bidi limit", "output limit", "cancel publication"] as const)
test(`RTL indentation preserves source and prior output on ${failure}`, async () => {
  const input = fixture(`<w:bidi/><w:ind w:left="${failure === "no width" ? "8640" : "1440"}"/>`, failure === "bidi limit" ? "M".repeat(65537) : "Marker");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "no width" || failure === "bidi limit") {
      assert.equal((await run()).exitCode, 1);
      assert.ok(stderr.includes(failure === "no width" ? "no text width" : "bidi paragraph working limit"), stderr);
    } else await assert.rejects(run, failure === "output limit" ? /Output byte limit/ : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
