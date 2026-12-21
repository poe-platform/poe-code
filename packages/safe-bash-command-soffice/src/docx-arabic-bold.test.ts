import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-arabic-bold/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-arabic-bold/${name}.docx`, import.meta.url)));
// Recorded from LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Preserve authored lam-alef
// Unicode, rather than the reference PDF's defective extraction mapping.
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes), expected = reference[name];
  assert.equal(pdf.pageCount, 1);
  const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n");
  assert.equal(text.trim(), "Before سلام ABC سلام After\nSecond body paragraph.");
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  const arabic = glyphs.filter(g => g.fontName.includes("DejaVu")).sort((a, b) => a.matrix[4] - b.matrix[4]);
  assert.equal(arabic.length, 6);
  for (const [i, glyph] of arabic.entries()) {
    const oracle = expected.arabic[i % 3]!;
    assert.equal(glyph.fontName.split("+").at(-1), oracle.font.split("+").at(-1), `${name}: Arabic weight`);
    assert.equal(glyph.fontSize, oracle.size);
    assert.ok(Math.abs(glyph.advanceWidth - oracle.advance) < 0.025, `${name}: shaped Arabic advance`);
    assert.ok(glyph.outline, "real Arabic outlines");
    const xs = glyph.outline.segments.flatMap(s => ["x", "x1", "x2"].flatMap(k => k in s ? [(s as unknown as Record<string, number>)[k]! - glyph.matrix[4]] : []));
    const ys = glyph.outline.segments.flatMap(s => ["y", "y1", "y2"].flatMap(k => k in s ? [(s as unknown as Record<string, number>)[k]! - glyph.baselineY] : []));
    for (const [j, bound] of [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].entries())
      assert.ok(Math.abs(bound - oracle.bounds[j]!) < 0.001, `${name}: Arabic outline bound ${j}`);
  }
  const latin = glyphs.filter(g => !g.fontName.includes("DejaVu"));
  assert.equal(latin.map(g => g.unicode).join(""), "BeforeABCAfterSecondbodyparagraph.");
  for (const [i, glyph] of latin.entries()) {
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName.split("+").at(-1), i >= 6 && i < 9 ? expected.latinFont.split("+").at(-1) : "LiberationSans");
  }
  // The recorded Writer positions round font fallback spacing; compare the
  // Arabic outlines/advances above exactly and retain sub-point placement bounds.
  assert.ok(Math.abs(latin[6]!.matrix[4] - expected.latinX) < 0.2, `${name}: ABC position ${latin[6]!.matrix[4]}`);
  assert.ok(Math.abs(latin[9]!.matrix[4] - expected.afterX) < 0.35, `${name}: After position ${latin[9]!.matrix[4]}`);
  assert.ok(Math.abs(latin[0]!.baselineY - expected.firstBaseline) < 0.1, `${name}: first baseline`);
  assert.ok(Math.abs(latin[14]!.baselineY - expected.secondBaseline) < 0.2, `${name}: next paragraph baseline`);
}

for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`Arabic bCs preserves mixed-run weight and WASM geometry: ${name}`, async () => {
  const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    appearance(await readFuseFile(fs, "/input.pdf"), name);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "async", "file"] as const) test(`Arabic bCs survives the ${route} API`, async () => {
  const input = await fixture("direct"), original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file conversion");
    appearance(route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, "direct");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const failure of ["limit", "cancel", "storage"] as const) test(`Arabic bCs ${failure} preserves source and published output`, async t => {
  const input = await fixture("direct"), fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  const controller = new AbortController(), write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("DejaVuSans-Bold")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("Arabic font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : {}});
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected, "failure occurs during bold font publication");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const source of ["direct", "defaults", "paragraph", "character", "toggle", "0", "false", "off"] as const)
test(`Arabic bCs resolves ${source} and wraps with bounded storage`, async t => {
  const reset = ["0", "false", "off"].includes(source), bold = !reset && source !== "toggle";
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const phrase = "سلام ABC ", text = phrase.repeat(20).trim();
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:pStyle w:val="Paragraph"/><w:ind w:right="5000"/></w:pPr><w:r><w:rPr>${["character", "toggle"].includes(source) || reset ? '<w:rStyle w:val="Child"/>' : ""}${source === "direct" ? '<w:bCs/>' : reset ? `<w:bCs w:val="${source}"/>` : ""}</w:rPr><w:t>${text}</w:t></w:r></w:p><w:p><w:r><w:rPr><w:bCs w:val="0"/></w:rPr><w:t>سلام After</w:t></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr>${source === "defaults" ? '<w:bCs/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:bCs/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Paragraph">${source === "paragraph" ? '<w:basedOn w:val="Base"/>' : ""}</w:style><w:style w:type="character" w:styleId="Bold"><w:name w:val="Bold"/><w:rPr><w:bCs/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Bold"/>${source === "toggle" ? '<w:rPr><w:bCs/></w:rPr>' : ""}</w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const fs = createMemoryFuseFileSystem(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text)));
    assert.equal(lines.join(" ").trim(), `${text} سلام After`);
    const arabic = glyphs.filter(g => g.fontName.includes("DejaVu") && g.unicode.trim());
    assert.ok(new Set(arabic.map(g => g.baselineY)).size > 3, "shaped words wrap");
    assert.ok(arabic.slice(0, -3).every(g => g.fontName.endsWith(bold ? "DejaVuSans-Bold" : "DejaVuSans")));
    assert.ok(arabic.slice(-3).every(g => g.fontName.endsWith("DejaVuSans")), "following run resets independently");
    for (const g of glyphs) assert.ok(g.matrix[4] >= 54 && g.matrix[4] + g.advanceWidth <= 558 - 250 + 0.05, "glyph stays within the line");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});
