import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
const samples = [
  {name: "default-tabs-next-360", text: "BeforeAfter", after: 126.1},
  {name: "default-tabs-next-720", text: "BeforeAfter", after: 126.1},
  {name: "default-tabs-next-1440", text: "BeforeAfter", after: 162.1},
  {name: "default-tabs-next-omitted", text: "BeforeAfter", after: 126.1},
  {name: "default-tabs-next-repeated", text: "BeforeAfterLast", after: 126.1, last: 162.1},
  {name: "default-tabs-next-long", text: "Before Before BeforeAfter", after: 234.1},
  {name: "bidi-tabs-next-ltr-latin-left", text: "BeforeAfter", after: 234.1},
  {name: "bidi-tabs-next-ltr-latin-right", text: "BeforeAfter", after: 208.8}
];
for (const route of ["command", "sync"] as const) for (const sample of samples)
it(`lays out body tabs without a glyph: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-default-tabs/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
  assert.ok(Math.abs(glyphs[sample.text.indexOf("After")]!.matrix[4] - sample.after) < 0.16);
  if (sample.last) assert.ok(Math.abs(glyphs[sample.text.indexOf("Last")]!.matrix[4] - sample.last) < 0.16);
  for (const glyph of glyphs) {
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
    assert.ok(Math.abs(glyph.baselineY - 708.75) < 0.06);
  }
});
for (const route of ["file", "async"] as const)
it(`uses the authored body tab grid (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-default-tabs/default-tabs-next-1440.docx", import.meta.url)));
  const glyphs = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
  assert.ok(Math.abs(glyphs[6]!.matrix[4] - 162.1) < 0.16);
});

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
function document(text: string, {width = 432, indent = "", stops = "", interval = "720"} = {}) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:pPr><w:pStyle w:val="Child"/>${stops}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text.split("\t").join('</w:t><w:tab/><w:t xml:space="preserve">')}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${Math.round((width + 180) * 20)}" w:h="15840"/><w:pgMar w:top="1440" w:left="1800" w:right="1800" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Base"><w:pPr>${indent}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`,
    "word/settings.xml": `<w:settings ${ns}><w:defaultTabStop w:val="${interval}"/></w:settings>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "sync"] as const) {
  for (const firstLine of [180, -180]) it(`anchors the grid at the margin with inherited indentation (${route}, ${firstLine})`, async () => {
    const glyphs = await convert(document("Before\tAfter", {indent: `<w:ind w:left="360" ${firstLine < 0 ? `w:hanging="${-firstLine}"` : `w:firstLine="${firstLine}"`}/>`}), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
    assert.equal(glyphs[0]!.matrix[4], 108.1 + firstLine / 20);
    assert.equal(glyphs[6]!.matrix[4], 162.1);
    assert.equal(glyphs[6]!.baselineY, glyphs[0]!.baselineY);
  });
  for (const width of [35, 36, 61.3, 61.4]) it(`wraps following text at a default-tab boundary (${route}, ${width}pt)`, async () => {
    const glyphs = await convert(document("A\tAfter", {width}), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "AAfter");
    assert.equal(glyphs[1]!.matrix[4], width < 61.35 ? 90.1 : 126.1);
    assert.equal(glyphs[1]!.baselineY < glyphs[0]!.baselineY, width < 61.35);
  });
  it(`uses the authored default after explicit stops (${route})`, async () => {
    const glyphs = await convert(document("A\tB\tC\tD", {stops: '<w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs>', interval: "1440"}), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCD");
    assert.deepEqual(glyphs.map(g => g.matrix[4]), [90.1, 126.1, 162.1, 234.1]);
  });
  it(`preserves spaces around tabs and empty tab spans (${route})`, async () => {
    const glyphs = await convert(document("\t\tA  \t  B", {interval: "360"}), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "A    B");
    assert.equal(glyphs[0]!.matrix[4], 126.1);
    assert.ok(Math.abs(glyphs.at(-1)!.matrix[4] - 150.77) < 0.03);
  });
}
for (const route of ["file", "command"] as const)
for (const failure of ["none", "storage limit", "cancel publication", "output limit"] as const)
it(`body default tabs preserve bounded storage and atomic output: ${failure} (${route})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(document("Before\tAfter", {interval: "1440"}))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384, "bounded backing writes");
        if (++writes === 8 && failure === "storage limit") throw stopped;
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        largest = Math.max(largest, bytes.length);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0 && writes > 0); assert.equal(closed, created);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    else {
      const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
      assert.equal(glyphs[6]!.matrix[4], 162.1);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const)
it(`uses the implicit grid with no styles or settings part (${route})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body><w:p><w:r><w:tab/><w:t>After</w:t></w:r></w:p></w:body></w:document>`)});
  const glyphs = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "After");
  // The qualified Writer profile uses 709 twips when no settings part is imported.
  assert.equal(glyphs[0]!.matrix[4], 107.55);
});

// Recorded actual Matbee 2.7.2 WASM (LibreOfficeDev 24.8.8.0.0):
// Arial 12 A-tab-B-tab-C, US Letter, 72pt margins. An empty settings part
// imports 720 twips; no settings part retains Writer's configured 1250
// hundredths-mm, quantized to 709 twips. These are profile-specific results.
for (const route of ["command", "sync"] as const)
for (const [setting, positions] of [
  ["absent", [72.1, 107.55, 143]],
  ["empty", [72.1, 108.1, 144.1]],
  ["709", [72.1, 107.55, 143]],
  ["720", [72.1, 108.1, 144.1]],
  ["1440", [72.1, 144.1, 216.1]]
] as const)
it(`resolves the recorded body default tab grid: ${setting} settings (${route})`, async () => {
  const entries: Record<string, string> = {
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>A</w:t><w:tab/><w:t>B</w:t><w:tab/><w:t>C</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${setting === "absent" ? "" : '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'}</Types>`,
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${setting === "absent" ? "" : '<Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>'}</Relationships>`
  };
  if (setting !== "absent") entries["word/settings.xml"] = `<w:settings ${ns}>${setting === "empty" ? "" : `<w:defaultTabStop w:val="${setting}"/>`}</w:settings>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
  const glyphs = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABC");
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - positions[index]!) < 0.01, `${glyph.unicode}: ${glyph.matrix[4]} vs ${positions[index]}`);
    assert.ok(Math.abs(glyph.baselineY - 708.75) < 0.01);
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
  }
});
