import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-pdf-pageref.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-pageref/${id}.docx`, import.meta.url)));
function edit(source: Uint8Array, transform: (xml: string) => string) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", encode(transform(decode(entries.get("word/document.xml")))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(source: Uint8Array, route = "command", format = "pdf") {
  const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
  if (route === "bytes") {
    const files = new Map([["/input.docx", source.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), source);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}
function text(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  return Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs.map(g => g.unicode).join(""));
}
async function check(output: Uint8Array, expected: typeof reference.cases[number]) {
  assert.deepEqual(text(output), expected.pages.map(page => page.text));
  const display = PdfDocument.load(output), pdf = await PDFDocument.load(output);
  for (const [index, page] of expected.pages.entries()) {
    const glyph = display.getPage(index).evaluateDisplayList().glyphs[0]!;
    assert.ok(Math.abs(glyph.matrix[4] - page.origin[0]!) < 0.1);
    // Convert the PDF baseline to the reference's top-left coordinates.
    assert.ok(Math.abs(pdf.getPage(index).getHeight() - glyph.baselineY - page.origin[1]!) < 0.1);
  }
  const links = pdf.getPages().flatMap(page => Array.from({length: page.node.Annots()?.size() ?? 0}, (_, index) => page.node.Annots()!.lookup(index, PDFDict)));
  assert.equal(links.length, 1);
  const action = links[0]!.lookup(PDFName.of("A"), PDFDict);
  assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
  const destination = action.lookup(PDFName.of("D"), PDFArray), target = pdf.getPage(expected.targetPage);
  assert.equal(destination.get(0).toString(), target.ref.toString());
  assert.equal(destination.get(1).toString(), "/XYZ");
  assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - expected.destination[0]!) < 0.1);
  assert.ok(Math.abs(target.getHeight() - destination.lookup(3, PDFNumber).asNumber() - expected.destination[1]!) < 0.1);
}
for (const expected of reference.cases) it(`resolves body PAGEREF PDF text and navigation (${expected.id})`, async () => {
  const source = fixture(expected.id);
  assert.equal(createHash("sha256").update(source).digest("hex"), expected.sourceSha256);
  await check(await convert(source), expected);
});
it("resolves a missing complex PAGEREF and a simple reference to an earlier target", async () => {
  const missing = edit(fixture("complex-target-later"), xml => xml.replace("PAGEREF Topic", "PAGEREF Missing"));
  await check(await convert(missing), reference.cases[3]!);
  const earlier = edit(fixture("simple-target-later"), xml => {
    const start = xml.indexOf("<w:p>"), firstEnd = xml.indexOf("</w:p>", start) + 6;
    const secondEnd = xml.indexOf("</w:p>", firstEnd) + 6;
    const first = xml.slice(start, firstEnd).replace("<w:p>", "<w:p><w:pPr><w:pageBreakBefore /></w:pPr>");
    const second = xml.slice(firstEnd, secondEnd).replace("<w:pPr><w:pageBreakBefore /></w:pPr>", "");
    return xml.slice(0, start) + second + first + xml.slice(secondEnd);
  });
  await check(await convert(earlier), reference.cases[2]!);
});
for (const route of ["file", "bytes"]) it(`resolves PAGEREF through the ${route} API`, async () => {
  await check(await convert(fixture("simple-target-later"), route), reference.cases[0]!);
});
it("keeps DOCX TXT REF caches, including missing bookmarks", async () => {
  for (const id of ["simple-target-later", "simple-missing"]) {
    const source = edit(fixture(id), xml => xml.replaceAll("PAGEREF", "REF"));
    assert.ok(decode(await convert(source, "command", "txt")).includes("Reference: 77 End."));
  }
});

it("lays out the resolved field at the same positions as literal page text", async () => {
  const source = fixture("simple-target-later");
  const output = PdfDocument.load(await convert(source));
  const literal = edit(source, xml => xml.replace('<w:fldSimple w:instr="PAGEREF Topic">', "").replace("</w:fldSimple>", "").replace(">77</w:t>", ">8</w:t>"));
  const control = PdfDocument.load(await convert(literal));
  for (let page = 0; page < output.pageCount; page++) {
    const actual = output.getPage(page).evaluateDisplayList().glyphs, expected = control.getPage(page).evaluateDisplayList().glyphs;
    assert.equal(actual.length, expected.length);
    for (const [index, glyph] of actual.entries()) {
      assert.equal(glyph.unicode, expected[index]!.unicode);
      assert.equal(glyph.fontSize, expected[index]!.fontSize);
      assert.equal(glyph.baselineY, expected[index]!.baselineY);
      // Writer rounds clickable field portions to its two-twip device grid.
      assert.ok(Math.abs(glyph.matrix[4] - expected[index]!.matrix[4]) < 0.1, `${page}:${index} ${glyph.matrix[4]} != ${expected[index]!.matrix[4]}`);
    }
  }
});

for (const id of ["simple-target-later", "complex-target-later"]) it(`evaluates empty and split PAGEREF caches once (${id})`, async () => {
  for (const cache of ["", '7</w:t></w:r><w:r><w:t>7']) {
    const source = edit(fixture(id), xml => xml.replace(">77</w:t>", `>${cache}</w:t>`));
    assert.deepEqual(text(await convert(source)), reference.cases[0]!.pages.map(page => page.text));
  }
});

it("uses the target section's displayed page format and ignores an explicit hyperlink switch", async () => {
  const source = edit(fixture("simple-target-later"), xml => xml.replace('w:fmt="decimal"', 'w:fmt="upperRoman"')
    .replace('w:instr="PAGEREF Topic"', 'w:instr="PAGEREF &quot;Topic&quot; \\h \\* MERGEFORMAT"'));
  assert.equal(text(await convert(source))[0], "Reference: VIII End.");
});

it("resolves a target moved by natural pagination", async () => {
  const source = edit(fixture("simple-target-later"), xml => xml.replace('w:h="15840"', 'w:h="2880"')
    .replace('w:top="1440" w:bottom="1440"', 'w:top="360" w:bottom="360"')
    .replace('<w:p><w:pPr><w:pageBreakBefore /></w:pPr>', '<w:p><w:r><w:t>Middle paragraph.</w:t></w:r></w:p>'.repeat(18) + '<w:p>'));
  const pages = text(await convert(source)), target = pages.findIndex(page => page.includes("Target phrase"));
  assert.ok(target > 1);
  assert.ok(pages[0]!.startsWith(`Reference: ${7 + target} End.`));
});

it("keeps unsupported PAGEREF switches and literal cache digits unchanged", async () => {
  const source = edit(fixture("simple-target-later"), xml => xml.replace('w:instr="PAGEREF Topic"', 'w:instr="PAGEREF Topic \\p"'));
  assert.equal(text(await convert(source))[0], "Reference: 77 End.");
});

for (const mode of ["cancel", "publish failure", "output limit"] as const)
it(`keeps PAGEREF PDF publication atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const source = fixture("simple-target-later"), saved = encode("previous PDF"), failure = new Error(mode);
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publish failure") throw failure;
      if (mode === "cancel") controller.abort(failure);
      return fs.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: backing, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
