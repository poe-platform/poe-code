import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/docx-continuation-tab-height/reference.json" with {type: "json"};

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-continuation-tab-height/${name}.docx`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// These are its DOCX exports, reopened by that same WASM. The three original
// ODT compatibility settings produce byte-identical DOCX inputs and identical
// recorded glyphs per group, so each distinct input is tested once.
// Tall tabs affect continuation lines only; NBSP and visible X affect both.
for (const sample of reference) it(`matches recorded DOCX continuation metrics: ${sample.name}`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), {glyphs} = page.evaluateDisplayList();
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  assert.deepEqual(glyphs.map(g => g.unicode), sample.glyphs.map(g => g.text));
  for (const [index, glyph] of glyphs.entries()) {
    const {text, x, y, font, size} = sample.glyphs[index]!;
    assert.equal(glyph.fontSize, size);
    assert.ok(font.endsWith(glyph.fontName));
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.0002, `${text}: tab position`);
    assert.ok(Math.abs(page.height - glyph.baselineY - y) < 0.0002,
      `${sample.name} ${text}: baseline ${page.height - glyph.baselineY}, expected ${y}`);
  }
});

// Derived controls keep the same imported defaults while varying layout only.
function document(tabSize: number, alignment = "left", spacing = "", wrap = false) {
  const parts = readZipArchiveEntries(fixture("tab"));
  const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const tab = `<w:r><w:rPr><w:sz w:val="${tabSize * 2}"/></w:rPr><w:tab/></w:r>`;
  const properties = `<w:pPr><w:pStyle w:val="Base"/><w:tabs><w:tab w:val="${alignment}" w:pos="2400"/></w:tabs>${spacing}</w:pPr>`;
  const body = wrap ? run("A ".repeat(40) + "C") + tab + run("12.34")
    : run("A") + tab + run("12.34") + "<w:r><w:br/></w:r>" + run("C") + tab + run("56.78");
  const paragraph = `<w:p>${properties}${body}</w:p>`;
  parts.set("word/document.xml", new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph}<w:p>${properties}${run("Reset")}</w:p>${paragraph}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="${wrap ? 6840 : 1080}"/></w:sectPr></w:body></w:document>`));
  return createStoredZipArchive(Object.fromEntries(parts));
}

for (const alignment of ["left", "right", "center", "decimal"]) it(`retains ${alignment} following-field width and tab advance`, async () => {
  const plain = (await convert(document(12, alignment))).getPage(0).evaluateDisplayList().glyphs;
  const tall = (await convert(document(36, alignment))).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(tall.map(g => [g.unicode, g.matrix[4], g.fontSize]), plain.map(g => [g.unicode, g.matrix[4], g.fontSize]));
  const lines = (glyphs: typeof tall) => [...new Set(glyphs.map(g => 792 - g.baselineY))].map(y => Math.round(y * 100) / 100);
  assert.deepEqual(lines(plain), [64, 77.6, 91.2, 104.8, 118.4]);
  assert.deepEqual(lines(tall), [64, 97.55, 118.4, 132, 165.55]);
});

it("includes tall tabs on automatically wrapped continuation lines", async () => {
  const plain = (await convert(document(12, "left", "", true))).getPage(0).evaluateDisplayList().glyphs;
  const tall = (await convert(document(36, "left", "", true))).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(tall.map(g => [g.unicode, g.matrix[4], g.fontSize]), plain.map(g => [g.unicode, g.matrix[4], g.fontSize]));
  assert.equal(tall[0]!.baselineY, plain[0]!.baselineY);
  const c = plain.findIndex(g => g.unicode === "C");
  assert.ok(plain[c]!.baselineY < plain[0]!.baselineY, "tab is after an automatic wrap");
  assert.ok(Math.abs(plain[c]!.baselineY - tall[c]!.baselineY - 19.95) < 0.0001);
});

for (const [rule, line] of [["atLeast", 240], ["atLeast", 1200], ["exact", 240]] as const)
it(`honors ${rule} line height ${line} with tall tabs`, async () => {
  const spacing = `<w:spacing w:line="${line}" w:lineRule="${rule}"/>`;
  const plain = (await convert(document(12, "left", spacing))).getPage(0).evaluateDisplayList().glyphs;
  const tall = (await convert(document(36, "left", spacing))).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(tall.map(g => [g.unicode, g.matrix[4], g.fontSize]), plain.map(g => [g.unicode, g.matrix[4], g.fontSize]));
  if (rule === "exact") assert.deepEqual(tall.map(g => g.baselineY), plain.map(g => g.baselineY));
  else {
    const c = tall.findIndex(g => g.unicode === "C");
    if (line === 240) assert.ok(Math.abs(tall[0]!.baselineY - tall[c]!.baselineY - 33.55) < 0.0001);
    else {
      // The 60pt minimum contains the full 36pt band. Its deeper descent
      // moves the baseline up within that box without moving the next paragraph.
      assert.ok(Math.abs(tall[c]!.baselineY - plain[c]!.baselineY - 7.25) < 0.0001);
      const reset = tall.findIndex(g => g.unicode === "R");
      assert.equal(tall[reset]!.baselineY, plain[reset]!.baselineY);
    }
  }
});

for (const mode of ["success", "output limit", "cancel", "storage"] as const)
it(`keeps tall-tab conversion bounded and atomic: ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("tab"), saved = new TextEncoder().encode("previous PDF");
  const scratch = new Set<unknown>();
  let reads = 0, diagnostic = "";
  const read = PagedStorage.prototype.read;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384);
    if (++reads === 100) {
      if (mode === "cancel") controller.abort(failure);
      if (mode === "storage") throw failure;
    }
    return read.call(this, position, length);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", saved);
    const pending = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (mode === "success") {assert.equal((await pending).exitCode, 0, diagnostic); assert.equal(PdfDocument.load(await readFuseFile(backing, "/input.pdf")).pageCount, 1);}
    else if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("storage"), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reads >= 100, "exercised retained reads");
    if (mode !== "success") assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
