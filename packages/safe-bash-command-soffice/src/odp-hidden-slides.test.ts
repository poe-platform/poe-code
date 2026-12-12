import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/odp-hidden-slides/hidden.odp", import.meta.url)));

async function convert(input: Uint8Array, filter: string | undefined, file: boolean) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", filter === undefined ? "pdf" : `pdf:impress_pdf_Export:${filter}`, "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally { await fs.destroy(); }
}

async function check(bytes: Uint8Array, names: string[], sizes: number[][]) {
  const pdf = PdfDocument.load(bytes);
  assert.deepEqual(pdf.getPages().map(page => page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")), names);
  assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), sizes);
  const document = await PDFDocument.load(bytes), outlines = document.catalog.lookup(PDFName.of("Outlines"), PDFDict);
  const destinations = new Map<string, number>();
  for (let ref = outlines.get(PDFName.of("First")); ref instanceof PDFRef;) {
    const item = document.context.lookup(ref, PDFDict), destination = item.lookup(PDFName.of("Dest"), PDFArray);
    const page = document.getPages().findIndex(page => page.ref === destination.get(0));
    assert.ok(page >= 0, "bookmark targets an exported page");
    destinations.set(item.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText(), page);
    ref = item.get(PDFName.of("Next"));
  }
  assert.deepEqual([...destinations].sort(), [...new Set(names)].map(name => [name.replace("SLIDE ", "Slide"), names.indexOf(name)]).sort());
}

for (const file of [false, true]) {
  // Recorded LibreOffice WASM 24.8.8.0.0 output: default SLIDE 1/3; enabled SLIDE 1/2/3, all 720 x 540.
  for (const value of [undefined, false, "false", true, "true"]) it(`resolves ODP drawing-page visibility (${file ? "file" : "command"}, ${JSON.stringify(value)})`, async () => {
    const names = value === true || value === "true" ? ["SLIDE 1", "SLIDE 2", "SLIDE 3"] : ["SLIDE 1", "SLIDE 3"];
    await check(await convert(fixture, value === undefined ? undefined : JSON.stringify({ExportHiddenSlides: {type: "boolean", value}}), file), names, names.map(() => [720, 540]));
  });
  for (const value of [true, false]) it(`accepts unwrapped ExportHiddenSlides (${file ? "file" : "command"}, ${value})`, async () => {
    const names = value ? ["SLIDE 1", "SLIDE 2", "SLIDE 3"] : ["SLIDE 1", "SLIDE 3"];
    await check(await convert(fixture, JSON.stringify({ExportHiddenSlides: value}), file), names, names.map(() => [720, 540]));
  });
  it(`uses default visibility with malformed FilterData (${file ? "file" : "command"})`, async () => {
    await check(await convert(fixture, '{"ExportHiddenSlides":true', file), ["SLIDE 1", "SLIDE 3"], [[720, 540], [720, 540]]);
  });
}

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:fo="fo" xmlns:text="text" xmlns:presentation="presentation"';
const pages = [
  {name: "First", attributes: 'draw:style-name="Unknown"'},
  {name: "Inherited", attributes: 'draw:style-name="Inherited"'},
  {name: "Reset", attributes: 'draw:style-name="Reset"'},
  {name: "DirectHidden", attributes: 'presentation:visibility="hidden"'},
  {name: "Plain", attributes: ''},
  {name: "DirectVisible", attributes: 'draw:style-name="Inherited" presentation:visibility="visible"'}
];
const inherited = createStoredZipArchive({
  "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Hidden" style:family="drawing-page"><style:drawing-page-properties presentation:visibility="hidden"/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Wide"><style:page-layout-properties fo:page-width="720pt" fo:page-height="540pt"/></style:page-layout><style:page-layout style:name="Small"><style:page-layout-properties fo:page-width="400pt" fo:page-height="300pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="A" style:page-layout-name="Wide"/><style:master-page style:name="B" style:page-layout-name="Small"/></office:master-styles></office:document-styles>`),
  "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Inherited" style:family="drawing-page" style:parent-style-name="Hidden"/><style:style style:name="Reset" style:family="drawing-page" style:parent-style-name="Inherited"><style:drawing-page-properties presentation:visibility="visible"/></style:style></office:automatic-styles><office:body><office:presentation>${pages.map(({name, attributes}) => `<draw:page draw:name="${name}" draw:master-page-name="${name === "Reset" ? "B" : "A"}" ${attributes}><text:p>${name}</text:p><presentation:notes draw:style-name="Hidden"><draw:page><text:p>NOTE ${name}</text:p></draw:page></presentation:notes></draw:page>`).join("")}</office:presentation></office:body></office:document-content>`)
});

for (const file of [false, true]) for (const include of [false, true]) {
  for (const range of [undefined, "2", "4,2,1,2"]) it(`keeps inherited visibility, visible resets, dimensions and destinations (${file ? "file" : "command"}, hidden=${include}, range=${range})`, async () => {
    const visible = include ? pages.map(page => page.name) : ["First", "Reset", "Plain", "DirectVisible"];
    const names = range ? range.split(",").map(page => visible[Number(page) - 1]!) : visible;
    const filter = {ExportHiddenSlides: include, ...(range ? {PageRange: {type: "string", value: range}} : {})};
    await check(await convert(inherited, JSON.stringify(filter), file), names, names.map(name => name === "Reset" ? [400, 300] : [720, 540]));
  });
}

for (const include of [false, true]) for (const onlyNotes of [false, true]) for (const range of [undefined, "2,1,2"]) {
  it(`selects notes by their slide visibility, not the notes style (hidden=${include}, only=${onlyNotes}, range=${range})`, async () => {
    const visible = include ? pages.map(page => page.name) : ["First", "Reset", "Plain", "DirectVisible"];
    const selected = range ? range.split(",").map(page => visible[Number(page) - 1]!) : visible;
    const names = [...(onlyNotes ? [] : selected), ...selected.map(name => `NOTE ${name}`)];
    const filter = {ExportNotesPages: true, ExportOnlyNotesPages: onlyNotes, ExportHiddenSlides: include, ...(range ? {PageRange: range} : {})};
    const pdf = PdfDocument.load(await convert(inherited, JSON.stringify(filter), false));
    assert.deepEqual(pdf.getPages().map(page => page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")), names);
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), names.map(name => name.startsWith("NOTE ") ? [612, 792] : name === "Reset" ? [400, 300] : [720, 540]));
  });
}
