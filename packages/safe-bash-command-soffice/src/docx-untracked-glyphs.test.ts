import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import absoluteOrigin from "./fixtures/docx-untracked-glyphs/absolute-origin.json" with {type: "json"};
import reference from "./fixtures/docx-untracked-glyphs/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM glyph origins.
const source = await readFile(new URL("./fixtures/docx-untracked-glyphs/body.docx", import.meta.url));
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(source);
  const xml = new TextDecoder().decode(entries.get("word/document.xml"))
    .replaceAll('="Arial"', `="${sample.family}"`)
    .replace('<w:sz w:val="18"/>', `<w:sz w:val="${sample.size * 2}"/>${sample.face.includes("bold") ? "<w:b/>" : ""}${sample.face.includes("italic") ? "<w:i/>" : ""}`)
    .replace('>AAAA<', `>${sample.text}<`);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of reference)
if (route === "sync" || sample.size === 9 && (sample.text === "AAAA" && (sample.face === "regular" || sample.face === "italic") || sample.family === "Times New Roman" && sample.face === "bolditalic"))
it(`quantizes untracked body glyphs: ${sample.family} ${sample.size} ${sample.face} ${sample.text} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected[0]);
    assert.equal(glyph.fontSize, sample.size);
    const origin = expected[3] as number[];
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.0001);
  }
});

for (const family of ["Arial", "Caladea", "Aptos", "Noto Sans"])
for (const failure of ["limit", "cancel", "storage"] as const)
it(`preserves untracked ${family} source and output on ${failure}`, async t => {
  const input = fixture({...reference[0]!, family}), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes(`/BaseFont /${family === "Arial" ? "LiberationSans" : family === "Aptos" ? "NotoSerif" : family === "Noto Sans" ? "NotoSans" : "Caladea"}`)) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}},
      signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : {}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const family of ["Arial", "Caladea", "Aptos", "Noto Sans"])
it(`keeps untracked ${family} paragraph storage bounded while wrapping`, async t => {
  const entries = readZipArchiveEntries(fixture({...reference[0]!, family})), text = "AAAA ".repeat(100).trim();
  entries.set("word/document.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("word/document.xml")).replace(">AAAA<", `>${text}<`)));
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); return write.call(this, position, bytes);
  });
  const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), "file");
  assert.equal(glyphs.filter(glyph => glyph.unicode === "A").length, 400);
  assert.ok(new Set(glyphs.map(glyph => glyph.baselineY)).size > 3);
  assert.ok(glyphs.every(glyph => glyph.matrix[4] >= 90 && glyph.matrix[4] + glyph.advanceWidth <= 522.1));
  assert.ok(largestRead <= 16384, `read ${largestRead}`);
  assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
});

// Recorded actual Matbee 2.7.2 WASM: the same Arial 10 text at 0 and ±36pt.
// E→S layout positions are 13471 and 14272 in 1/120pt units. Subtracting
// (900 + position/12) gives 66.74999999999977 PDF1 units: the signed
// adjustment truncates to 0 at x90pt, but stays -1 at x126pt and x54pt.
for (const route of ["sync", "command"] as const)
for (const split of [false, true])
it(`retains absolute ordinary glyph positions across equivalent runs (${route}, split=${split})`, async () => {
  let input: Uint8Array = new Uint8Array(await readFile(new URL("./fixtures/docx-untracked-glyphs/absolute-origin.docx", import.meta.url)));
  if (split) {
    const entries = readZipArchiveEntries(input);
    const properties = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" /><w:sz w:val="20" /></w:rPr>';
    const xml = new TextDecoder().decode(entries.get("word/document.xml")).replaceAll(
      "NUMPAGES", `NUMPAGE</w:t></w:r><w:r>${properties}<w:t>S`);
    entries.set("word/document.xml", new TextEncoder().encode(xml));
    input = createStoredZipArchive(Object.fromEntries(entries));
  }
  const glyphs = await convert(input, route);
  const expected = absoluteOrigin.flatMap(row => [...row.text].map((character, index) => ({character, origin: row.origins[index]!})));
  assert.equal(glyphs.length, expected.length);
  for (const [index, glyph] of glyphs.entries()) {
    const {character, origin} = expected[index]!;
    assert.equal(glyph.unicode, character);
    assert.equal(glyph.fontSize, 10);
    assert.equal(glyph.fontName, "LiberationSans");
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.0001);
  }
});
