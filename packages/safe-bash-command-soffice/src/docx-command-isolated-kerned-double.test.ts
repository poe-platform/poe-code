import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";
import recorded from "./fixtures/docx-command-isolated-kerned-double.json" with {type: "json"};

function document(family: string, kerning: string, layout: string, decoration = "double") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const font = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="28"/>`;
  const u = `<w:u w:val="${decoration}"/>`;
  const run = (text: string, selected = true) => `<w:r><w:rPr>${font}${selected ? u : '<w:u w:val="none"/>'}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const suffix = '<w:r><w:rPr><w:u w:val="none"/></w:rPr><w:t>Body</w:t></w:r>';
  const selected = layout === "end" ? run("A") + run("VTo", false)
    : layout === "island" ? run("T", false) + run("o")
    : layout === "selection" ? run("A", false) + run("VTo")
    : layout === "split" ? [..."AVTo "].map(c => run(c)).join("")
    : layout === "literal" ? run("9) ") : layout === "words" ? run("AV To ")
    : layout === "leading" ? run(" AV To") : layout === "repeated" ? run("AV  To ")
    : layout === "ending" ? run("To AV") : layout === "label" ? "" : run("AVTo ");
  const parts = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    'word/document.xml': `<w:document ${ns}><w:body><w:p><w:pPr>${layout === 'label' ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : '<w:ind w:left="360"/>'}</w:pPr>${selected}${suffix}</w:p><w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    'word/styles.xml': kerning === 'default' ? `<w:styles ${ns}/>` : `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="${kerning === 'on' ? 2 : 0}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    'word/numbering.xml': `<w:numbering ${ns}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/><w:suff w:val="space"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr>${font}${u}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`
  };
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts)
    .map(([name, value]) => [name, new TextEncoder().encode(value)])));
}

async function convert(input: Uint8Array) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded reads"); return read(...args);};
    fs.write = async (...args) => {assert.ok(args[3].length <= 16384, "bounded writes"); return write(...args);};
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [288, 792]);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Strokes are recorded from actual LibreOfficeDev 24.8.8.0.0 WASM / Matbee 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Input/reference hashes identify
// the original documents; the builder keeps their relevant document properties.
// Glyph hashes come from the archived command PDFs before the paint correction.
// Two expanded Arial pages have existing glyph differences from WASM; these
// assertions deliberately preserve those glyphs and test decoration separately.
for (const sample of recorded) it(`paints recorded isolated double underline ${sample.id}`, async () => {
  const page = await convert(document(sample.family, sample.kerning, sample.layout === "end" ? "ending" : sample.layout));
  assert.equal(createHash("sha256").update(JSON.stringify(page.glyphs)).digest("hex"), sample.glyphSha256, "every archived glyph record retained");
  const paths = page.paths.map(({segments, strokeColor, strokeWidth}) => ({segments, strokeColor, strokeWidth}));
  // Only discard floating-point arithmetic noise, never device-coordinate errors.
  const geometry = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === "number" ? Math.round(item * 1e9) / 1e9 : item));
  assert.deepEqual(geometry(paths), geometry(sample.paths), "complete strokes, with no extra paint on Body");
});

for (const family of ["Arial", "Courier New"]) for (const kerning of ["off", "on", "default"])
it(`keeps equivalent double selection runs and all glyphs (${family}, ${kerning})`, async () => {
  const joined = await convert(document(family, kerning, "pair"));
  const split = await convert(document(family, kerning, "split"));
  assert.deepEqual(split, joined);
});

// Selection boundaries share the accepted single span; double changes only its
// two stroke metrics. Real incoming AV/To and outgoing AV pairs stay with the
// same selection, while the complete glyph arrays remain those of single paint.
for (const layout of ["end", "island", "selection"]) for (const family of ["Arial", "Courier New"])
it(`keeps pair ownership at the double selection ${layout} (${family})`, async () => {
  const single = await convert(document(family, "on", layout, "single"));
  const double = await convert(document(family, "on", layout));
  assert.deepEqual(double.glyphs, single.glyphs);
  assert.equal(single.paths.length, 1);
  assert.equal(double.paths.length, 2);
  const [singleStart, singleEnd] = single.paths[0]!.segments;
  assert.ok(singleStart?.kind === "move" && singleEnd?.kind === "line");
  for (const path of double.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - singleStart.x) < 1e-9);
    assert.ok(Math.abs(end.x - singleEnd.x) < 1e-9);
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps isolated double output atomic on ${failure}`, async t => {
  const input = document("Arial", "on", "repeated"), previous = new TextEncoder().encode("saved PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel isolated double paint");
  let painted = false;
  if (failure === "cancel") {
    const append = RetainedPdf.prototype.append;
    t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
      await append.call(this, value);
      if (typeof value === "string" && value.includes(" l\nS\n")) {painted = true; controller.abort(reason);}
    });
  }
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.equal(painted, true);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
