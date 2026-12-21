import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";
import recorded from "./fixtures/docx-isolated-kerned-underline/wasm.json" with {type: "json"};

function parts(family: string, kerning: string, layout: string, decorated = true) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const font = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="28"/>`;
  const u = `<w:u w:val="${decorated ? 'single' : 'none'}"${layout === 'paint' ? ' w:color="FF0000"' : ''}/>`;
  const run = (text: string, props = '', selected = true) => `<w:r><w:rPr>${font}${selected ? u : '<w:u w:val="none"/>'}${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const suffix = '<w:r><w:rPr><w:u w:val="none"/></w:rPr><w:t>Body</w:t></w:r>';
  const selected = layout === 'end' ? run('A') + run('VTo', '', false) : layout === 'island' ? run('T', '', false) + run('o') : layout === 'literal' ? run('9) ') : layout === 'split' ? [...'AVTo'].map(c => run(c)).join('')
    : layout === 'color' ? run('AV', '<w:color w:val="FF0000"/>') + run('To', '<w:color w:val="0000FF"/>')
    : layout === 'selection' ? run('A', '', false) + run('VTo')
    : layout === 'paint' ? run('AVTo', '<w:color w:val="0000FF"/>')
    : layout === 'label' ? '' : run('AVTo');
  return {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    'word/document.xml': `<w:document ${ns}><w:body><w:p><w:pPr>${layout === 'label' ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : '<w:ind w:left="360"/>'}</w:pPr>${selected}${suffix}</w:p><w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    'word/styles.xml': kerning === 'default' ? `<w:styles ${ns}/>` : `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${kerning === 'default' ? '' : `<w:kern w:val="${kerning === 'on' ? 2 : 0}"/>`}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    'word/numbering.xml': `<w:numbering ${ns}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/><w:suff w:val="space"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr>${font}${u}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`
  };
}

async function convert(sample: typeof recorded[number], route = "command") {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts(sample.family, sample.kerning, sample.layout, sample.decorated))
    .map(([name, value]) => [name, new TextEncoder().encode(value)])));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  try {
    if (route === "sync") {
      const files = new Map([["/input.docx", input]]);
      const result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.pdf"]);
      const pdf = PdfDocument.load(files.get("/input.pdf")!);
      assert.equal(pdf.pageCount, 1);
      assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [288, 792]);
      return pdf.getPage(0).evaluateDisplayList();
    }
    await writeFuseFile(fs, "/input.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded reads"); return read(...args);};
    fs.write = async (...args) => {assert.ok(args[3].length <= 16384, "bounded writes"); return write(...args);};
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [288, 792]);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded actual LibreOffice WASM 24.8.8.0.0 / Matbee 2.7.2 geometry.
// Keep each renderer's exact glyph records, including completed color and size portions.
// Color-split common selections remain on their existing path; their recorded
// WASM geometry documents the separate mismatch without broadening admission.
for (const route of ["command", "sync"]) for (const sample of recorded) it(`retains isolated single underline ${sample.id} (${route})`, async () => {
  const page = await convert(sample, route);
  assert.equal(createHash("sha256").update(JSON.stringify(page.glyphs)).digest("hex"), route === "sync" ? sample.syncGlyphSha256 : sample.glyphSha256, "every glyph record retained");
  if (sample.colorOrigins) for (const [index, expected] of sample.colorOrigins.entries())
    assert.ok(Math.abs(page.glyphs[index]!.matrix[4] - expected) < 0.0001, "completed color origin matches recorded WASM");
  const paths = page.paths.map(({segments, strokeColor, strokeWidth, strokeMatrix}) => ({segments, strokeColor, strokeWidth, strokeMatrix}));
  // Normalize only arithmetic noise, using the existing recorded-geometry precision.
  const geometry = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === "number" ? Math.round(item * 1e9) / 1e9 : item));
  assert.deepEqual(geometry(paths), geometry(route === "sync" ? sample.syncPreservedPaths ?? sample.paths : sample.preservedPaths ?? sample.paths));
});

it("shares isolated kerned single geometry through the file API", async () => {
  const sample = recorded.find(sample => sample.id === "Arial-on-pair-single")!;
  assert.deepEqual(await convert(sample, "file"), await convert(sample));
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps isolated kerned output atomic on ${failure}`, async t => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts("Arial", "on", "end"))
    .map(([name, value]) => [name, new TextEncoder().encode(value)])));
  const previous = new TextEncoder().encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel isolated underline paint");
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
