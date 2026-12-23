import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (kind: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numpages-formats/${kind}.docx`, import.meta.url)));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const content = decode(readZipArchiveEntries(output).get("content.xml"));
  const nodes = [...elements(parseXml(content))];
  const fields = nodes.filter(node => node.localName === "page-count");
  assert.equal(fields.length, 8);
  // Recorded @matbee/libreoffice-converter 2.7.2 (LibreOfficeDev 24.8.8.0.0):
  // default, roman, ROMAN, alphabetic, ALPHABETIC, Arabic, roman/MERGEFORMAT,
  // MERGEFORMAT/ROMAN. Reread after adding a page updates all eight live fields.
  assert.deepEqual(fields.map(node => node.attributes.find(attribute => attribute.localName === "num-format")?.value), [undefined, "i", "I", "a", "A", "1", "i", undefined]);
  assert.equal(nodes.filter(node => node.localName === "page-number").length, 0);
  assert.ok(!content.includes(">77<"), "stale field caches must not become literal text");
}

for (const kind of ["simple", "complex"]) it(`preserves all eight live NUMPAGES formats through the command (${kind})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(kind), original = input.slice();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"];
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    inspect(await readFuseFile(fs, "/output/source.odt"));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["output", "source.docx"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["source.odt"]);
  } finally {await fs.destroy();}
});

it("preserves formatted total-page fields through the memory SDK", async () => {
  const input = fixture("simple"), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!);
  assert.deepEqual(files.get("/source.docx"), original);
});

for (const mode of ["output limit", "cancel"] as const) it(`preserves formatted NUMPAGES input and previous output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("complex"), saved = new TextEncoder().encode("previous");
  const controller = new AbortController(), failure = new Error(mode);
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(failure); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("recalculates every formatted total-page field after adding an ODT page", async () => {
  const files = new Map<string, Uint8Array>([["/source.docx", fixture("complex")]]);
  const exported = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(exported.exitCode, 0, exported.stderr);
  const original = files.get("/source.odt")!, parts = readZipArchiveEntries(original);
  parts.set("content.xml", new TextEncoder().encode(decode(parts.get("content.xml"))
    .replace("</office:automatic-styles>", '<style:style style:name="AddedPage" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles>')
    .replace("</office:text>", '<text:p text:style-name="AddedPage">Added page</text:p></office:text>')));
  const edited = createStoredZipArchive(Object.fromEntries(parts));
  inspect(edited);
  for (const [input, pages, values] of [[original, 3, ["3", "iii", "III", "c", "C", "3", "iii", "3"]], [edited, 4, ["4", "iv", "IV", "d", "D", "4", "iv", "4"]]] as const) {
    files.set("/source.odt", input);
    const result = await runSofficeCli(["--convert-to", "pdf", "/source.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/source.pdf")!);
    assert.equal(pdf.pageCount, pages);
    assert.deepEqual(pdf.getPage(1).extractText().trim().split("\n"), values.map((value, index) => `${["default", "roman", "ROMAN", "alphabetic", "ALPHABETIC", "Arabic", "roman-merge", "merge-ROMAN"][index]}: ${value}`));
    assert.deepEqual(files.get("/source.odt"), input);
  }
});
