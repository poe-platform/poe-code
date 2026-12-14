import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-header-before-spacing.json" with {type: "json"};

// Baselines recorded from actual LibreOffice WASM 24.8.8 / converter 2.7.2
// (wrapper b72a3d5, self-reported core d1c9e0e4), with after-spacing zero.
const source = new Uint8Array(await readFile(new URL("./fixtures/docx-header-font-baseline.docx", import.meta.url)));
const near = (actual: number, expected: number, tolerance = 0.011) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
function input(family: string, size: number, before: number | undefined, inherited = false, edge = 36) {
  const entries = readZipArchiveEntries(source);
  const run = (size: number, text: string) => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr>${text}</w:r>`;
  entries.set("word/header-script.xml", new TextEncoder().encode(`<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr>${inherited ? '<w:pStyle w:val="HeaderChild"/>' : ""}<w:spacing ${before === undefined ? "" : `w:before="${before * 20}"`} w:after="0"/></w:pPr>${run(size, "<w:t>HH HH</w:t>")}</w:p></w:hdr>`));
  if (edge !== 36) entries.set("word/document.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("word/document.xml")).replace('w:header="720"', `w:header="${edge * 20}"`)));
  if (inherited) entries.set("word/styles.xml", new TextEncoder().encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="HeaderBase"><w:pPr><w:spacing w:before="400"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="HeaderChild"><w:basedOn w:val="HeaderBase"/></w:style></w:styles>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: string, pages = 1) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, pages);
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return Array.from({length: pages}, (_, page) => [...pdf.getPage(page).evaluateDisplayList().glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4])).flat();
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync", "bytes"]) for (const expected of measurements)
if (route !== "bytes" || expected.family === "Arial" && expected.size === 24)
it(`honors first header spacing for ${expected.id} (${route})`, async () => {
  const glyphs = await convert(input(expected.family, expected.size, expected.before), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "HH HHBefore X AfterSecond body paragraph.");
  for (const glyph of glyphs.slice(0, 5)) {
    near(792 - glyph.baselineY, expected.header);
    assert.equal(glyph.fontSize, expected.size);
  }
  near(glyphs[0]!.matrix[4], 90.1);
  near(792 - glyphs[5]!.baselineY, expected.body);
  near(glyphs[5]!.baselineY - glyphs[19]!.baselineY, 25.85);
});

for (const route of ["command", "sync", "bytes"])
it(`resolves named inherited header spacing and direct override/reset (${route})`, async () => {
  for (const before of [undefined, 10, 0]) {
    const glyphs = await convert(input("Arial", 24, before, true), route);
    near(792 - glyphs[0]!.baselineY, 58.55 + (before ?? 20));
  }
  const glyphs = await convert(input("Arial", 24, 20, false, 18), route);
  near(792 - glyphs[0]!.baselineY, 60.55);
});

for (const route of ["command", "sync", "bytes"])
it(`honors spacing on first, even and repeated default headers (${route})`, async () => {
  const entries = readZipArchiveEntries(input("Arial", 24, 20));
  for (const [name, before] of [["first", 0], ["even", 10]] as const) {
    const variant = readZipArchiveEntries(input("Arial", 24, before));
    entries.set(`word/header-${name}.xml`, variant.get("word/header-script.xml")!);
  }
  entries.set("word/_rels/document.xml.rels", new TextEncoder().encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["script", "first", "even"].map(name => `<Relationship Id="${name}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header-${name}.xml"/>`).join("")}<Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>`));
  entries.set("word/settings.xml", new TextEncoder().encode('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:evenAndOddHeaders/></w:settings>'));
  entries.set("word/document.xml", new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${Array.from({length: 5}, (_, page) => `<w:p><w:r>${page ? '<w:br w:type="page"/>' : ""}<w:t>Body</w:t></w:r></w:p>`).join("")}<w:sectPr><w:headerReference w:type="default" r:id="script"/><w:headerReference w:type="first" r:id="first"/><w:headerReference w:type="even" r:id="even"/><w:titlePg/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`));
  const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), route, 5);
  for (const [page, before] of [0, 10, 20, 10, 20].entries()) {
    const onPage = glyphs.slice(page * 9, (page + 1) * 9);
    assert.equal(onPage.map(g => g.unicode).join(""), "HH HHBody");
    near(792 - onPage[0]!.baselineY, 58.55 + before);
    near(792 - onPage[5]!.baselineY, before === 0 ? 83.25 : 76.9 + before);
  }
});
