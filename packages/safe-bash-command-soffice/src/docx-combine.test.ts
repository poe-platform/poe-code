import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-combine/metrics.json" with {type: "json"};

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
// Glyph vectors recorded from LibreOffice WASM 24.8.8; no reference runtime in tests.
// Command and sync cover both renderers; shared wrappers keep body and note controls.
for (const route of ["command", "file", "async", "sync"] as const) for (const sample of measurements)
if (route === "command" || route === "sync" || [
  "eastasian-next-body-combine1",
  "combine-font-next-footnote-threewords-courier",
  "combine-endmark-next-endnote-large"
].includes(sample.name))
it(`combined character layout: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-combine/${sample.name}.docx`, import.meta.url)));
  const glyphs = (await convert(input, route)).filter(g => g.unicode.trim());
  const expected = sample.glyphs.filter(g => g.text.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const target = expected[index]!;
    assert.equal(glyph.fontSize, target.size, `glyph ${index} size`);
    assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.35, `glyph ${index} x: ${glyph.matrix[4]} vs ${target.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.15, `glyph ${index} y: ${792 - glyph.baselineY} vs ${target.y}`);
  }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const encode = (text: string) => new TextEncoder().encode(text);
function document(kind: "body" | "footnote" | "endnote", text: string, properties = '<w:eastAsianLayout w:combine="1"/>', styles = "", size = 12, family = "Arial", narrow = false) {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const content = `<w:p>${kind === "body" ? "" : `<w:r><w:${kind}Ref/></w:r>`}${run("Before ")}${run(text, properties)}${run(" after")}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${kind === "body" ? content : `<w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="${narrow ? 9200 : 1440}" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`,
    ...(kind === "body" ? {} : {
      "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
      [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1">${content}</w:${kind}></w:${kind}s>`
    })
  }).map(([name, value]) => [name, encode(value)])));
}
for (const kind of ["body", "footnote", "endnote"] as const)
for (const [size, family] of [[9, "Arial"], [18, "Times New Roman"], [24, "Courier New"]] as const)
it(`combined ${kind} inherits character styles and resets at ${size}pt ${family}`, async () => {
  const styles = '<w:style w:type="character" w:styleId="Base"><w:rPr><w:eastAsianLayout w:combine="1"/><w:b/><w:color w:val="123456"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>';
  const properties = '<w:rStyle w:val="Child"/>';
  const glyphs = await convert(document(kind, "Ab CD", properties, styles, size, family), "sync");
  const combined = glyphs.filter(g => "ACD".includes(g.unicode));
  assert.ok(combined.every(g => g.fontSize === size / 2));
  assert.ok(combined.every(g => g.fontName.includes("Bold")));
  assert.deepEqual(combined[0]!.color, {r: 0.070588, g: 0.203922, b: 0.337255});
  assert.ok(Math.abs(combined[0]!.matrix[4] - combined[1]!.matrix[4]) < 0.001);
  assert.ok(combined[0]!.baselineY > combined[1]!.baselineY);
  for (const flag of ["0", "false", "off"]) {
    const reset = await convert(document(kind, "Ab CD", `${properties}<w:eastAsianLayout w:combine="${flag}"/>`, styles, size, family), "sync");
    assert.ok(reset.filter(g => "ACD".includes(g.unicode)).every(g => g.fontSize === size));
  }
});
for (const kind of ["body", "footnote", "endnote"] as const)
it(`combined ${kind} wraps as a compact portion and preserves text order`, async () => {
  const input = document(kind, "Ab CD EF", undefined, "", 12, "Arial", true);
  const retained = await convert(input, "command"), buffered = await convert(input, "sync");
  for (const glyphs of [retained, buffered]) {
    const compact = glyphs.filter(g => g.fontSize === 6 && g.unicode.trim());
    assert.equal(compact.map(g => g.unicode).join(""), "AbCDEF");
    assert.equal(new Set(compact.map(g => g.baselineY)).size, 2);
    assert.ok(Math.abs(compact[0]!.matrix[4] - compact[4]!.matrix[4]) < 0.001);
    assert.ok(glyphs.filter(g => g.unicode === "a").at(-1)!.baselineY < glyphs.find(g => g.unicode === "B")!.baselineY);
  }
});

for (const route of ["command", "sync"] as const)
it(`combined text preserves adjacent underline, strike and highlight (${route})`, async () => {
  const input = document("body", "Ab CD");
  const entries = readZipArchiveEntries(input);
  entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace('<w:rPr></w:rPr>', '<w:rPr><w:u w:val="single"/><w:strike/><w:highlight w:val="yellow"/></w:rPr>')));
  const files = new Map([["/input.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = route === "sync" ? runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files) : await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!), page = pdf.getPage(0).evaluateDisplayList();
  assert.ok(pdf.extractText("raw").replaceAll("\n", "").includes("Ab CD"), `row break preserves text order: ${JSON.stringify(pdf.extractText("raw"))}`);
  assert.ok(page.paths.some(p => p.fillColor?.r === 1 && p.fillColor.g === 1 && p.fillColor.b === 0), "neighbor highlight is retained");
  assert.ok(page.paths.filter(p => p.strokeColor).length >= 2, "neighbor underline and strike are retained");
});
for (const kind of ["body", "footnote", "endnote"] as const)
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`combined ${kind} retains bounded storage and atomic output: ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(kind, "AVATAR To WA"), previous = encode("existing PDF");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw new Error("combined text storage failed");
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "none") {
      assert.equal((await operation).exitCode, 0);
      assert.ok(reads > 0 && writes > 0 && published > 0);
      assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).extractText().includes("AVATAR"));
    } else {
      if (failure === "storage") {
        assert.equal((await operation).exitCode, 1);
        assert.ok(stderr.includes("combined text storage failed"));
      } else await assert.rejects(operation, failure === "cancel publication" ? {name: "AbortError"} : /Output byte limit exceeded/);
      if (failure === "cancel publication") assert.ok(published > 0);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

it("combines adjacent runs into one portion without changing their faces or colors", async () => {
  const original = document("body", "Ab CD");
  const entries = readZipArchiveEntries(original), source = new TextDecoder().decode(entries.get("word/document.xml"));
  entries.set("word/document.xml", encode(source.replace('Ab CD</w:t>', 'Ab </w:t></w:r><w:r><w:rPr><w:eastAsianLayout w:combine="1"/><w:b/><w:color w:val="123456"/></w:rPr><w:t>CD</w:t>')));
  for (const route of ["command", "sync"] as const) {
    const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    const a = glyphs.find(g => g.unicode === "A")!, c = glyphs.find(g => g.unicode === "C")!;
    assert.equal(a.fontSize, 6); assert.equal(c.fontSize, 6);
    assert.ok(c.fontName.includes("Bold")); assert.ok(!a.fontName.includes("Bold"));
    assert.ok(a.baselineY > c.baselineY, "second run is on the second row");
    assert.ok(Math.abs(a.matrix[4] - c.matrix[4]) < 0.001, "both rows share the portion origin");
  }
});

for (const scope of ["defaults", "paragraph"] as const)
it(`combined text inherits ${scope} properties in retained and buffered conversion`, async () => {
  const styles = scope === "paragraph" ? '<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:eastAsianLayout w:combine="1"/></w:rPr></w:style><w:style w:type="paragraph" w:default="1" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>' : "";
  const entries = readZipArchiveEntries(document("body", "Ab CD", '<w:b w:val="0"/>', styles));
  entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replaceAll('<w:rPr></w:rPr>', '<w:rPr><w:eastAsianLayout w:combine="0"/></w:rPr>')));
  if (scope === "defaults") entries.set("word/styles.xml", encode(new TextDecoder().decode(entries.get("word/styles.xml")).replace('<w:rPr>', '<w:rPr><w:eastAsianLayout w:combine="1"/>')));
  for (const route of ["command", "sync"] as const) {
    const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    assert.ok(glyphs.filter(g => "ACD".includes(g.unicode)).every(g => g.fontSize === 6));
    assert.equal(glyphs.find(g => g.unicode === "B")!.fontSize, 12, "direct false resets the inherited paragraph/default property");
  }
});
