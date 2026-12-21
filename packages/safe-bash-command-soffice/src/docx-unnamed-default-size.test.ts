import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const fixture = async (id: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-unnamed-default-size/${id}.docx`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async", format = "pdf") {
  const original = input.slice(), args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
    fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0, stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [`input.${format}`]);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}
function page(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0);
}

// Complete packages recorded with @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev
// 24.8.8.0.0 Emscripten. Carlito is embedded here as Carlito-Regular.
for (const route of ["command", "sync"] as const) {
  for (const size of [12, 18]) for (const name of ["absent", "empty", "named", "space"])
  it(`matches recorded default paragraph size ${size}/${name} (${route})`, async () => {
    const glyphs = page(await convert(await fixture(`body-size-${size}-${name}`), route)).evaluateDisplayList().glyphs;
    const admitted = name === "named" || name === "space";
    assert.deepEqual(glyphs.flatMap(glyph => [...glyph.unicode].map(char => [char, glyph.fontName, glyph.fontSize])),
      [..."Before open after"].map(char => [char, admitted ? "LiberationSans" : "Carlito-Regular", admitted ? size : 11]));
  });
  for (const [id, size, baseline] of [
    ["endnote-12-named-separate", 12, 110.85], ["endnote-18-named-separate", 18, 123.4],
    ["endnote-no-style-separate", 11, 110.5], ["endnote-12-unnamed-separate", 11, 110.5], ["endnote-18-unnamed-separate", 11, 110.5]
  ] as const) it(`matches recorded unstyled endnote marker and separation ${id} (${route})`, async () => {
    const output = page(await convert(await fixture(id), route)), glyphs = output.evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Body 1.iiNote 1.");
    assert.deepEqual(glyphs.map(glyph => glyph.fontSize), [...Array<number>(7).fill(12), 7, size, ...Array<number>(7).fill(12)]);
    assert.ok(Math.abs(output.height - glyphs[9]!.baselineY - baseline) < 0.002);
  });
  it(`preserves unnamed style sizes in editable DOCX (${route})`, async () => {
    const input = await fixture("body-size-18-absent");
    assert.deepEqual(readZipArchiveEntries(await convert(input, route, "docx")), readZipArchiveEntries(input));
  });
  for (const [label, defaults, properties, name, expected] of [
    ["document default", '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="27"/></w:rPr></w:rPrDefault></w:docDefaults>', "", "", 13.5],
    ["direct half point", "", '<w:sz w:val="17"/>', "", 8.5],
    ["long nonempty name", "", "", `<w:name w:val="${"é".repeat(8193)}"/>`, 18],
    ["empty name element", "", "", "<w:name/>", 11]
  ] as const) it(`preserves ${label} over an unnamed default size (${route})`, async () => {
    const parts = readZipArchiveEntries(await fixture("body-size-18-absent")), encode = (value: string) => new TextEncoder().encode(value);
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    parts.set("word/styles.xml", encode(`<w:styles ${ns}>${defaults}<w:style w:type="paragraph" w:default="1" w:styleId="Normal">${name}<w:rPr><w:sz w:val="36"/></w:rPr></w:style></w:styles>`));
    parts.set("word/document.xml", encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr>${properties}</w:rPr><w:t>Size</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`));
    const glyphs = page(await convert(createStoredZipArchive(Object.fromEntries(parts)), route)).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontSize]), [..."Size"].map(char => [char, expected]));
  });
}
for (const route of ["file", "async"] as const) it(`ignores unnamed default sizes through ${route}`, async () => {
  const glyphs = page(await convert(await fixture("body-size-18-empty"), route)).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Before open after");
  assert.ok(glyphs.every(glyph => glyph.fontSize === 11));
});
