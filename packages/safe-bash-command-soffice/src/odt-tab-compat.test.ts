import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import recorded from "./fixtures/odt-tab-compat/recorded.json" with {type: "json"};

// Recorded LibreOfficeDev 24.8.8 WASM, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Inputs use complete
// WASM-saved settings, changing only AlignTabStopPosition between each trio.
// Archive SHA-256: 16b6d94002b0667891a19e5505bf475b87f1f6f9e4fecf58a0490724bf89a352.
// Origins are points from page top; 0.2pt allows existing glyph rounding.
// DOCX normalizes this flag to Word compatibility; ODT preserves it verbatim.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-tab-compat/${name}.odt`, import.meta.url)));
async function convert(input: Uint8Array, format = "pdf", failure?: "cancel" | "output") {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = new TextEncoder().encode("previous output"), original = input.slice();
  const outputPath = `/output/input.${format}`, scratch = new Set<unknown>();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, outputPath, previous);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs), release = fs.release.bind(fs), create = fs.createAnonymous!.bind(fs);
    fs.read = (...args) => {assert.ok(args[3] <= (format === "odt" ? 65536 : 16384)); return read(...args);};
    fs.write = (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
    fs.createAnonymous = async (...args) => {const entry = await create(...args); scratch.add(entry.fh); return entry;};
    fs.release = (...args) => {scratch.delete(args[1]); return release(...args);};
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (...args) => {controller.abort(); return publish(...args);};
    }
    let diagnostic = "";
    const execute = async () => createSofficeCommand({limits: failure === "output" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure) await assert.rejects(execute, failure === "cancel" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else assert.equal((await execute()).exitCode, 0, diagnostic);
    fs.read = read;
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [`input.${format}`]);
    assert.equal(scratch.size, 0);
    const output = await readFuseFile(fs, outputPath);
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally {await fs.destroy();}
}

for (const sample of recorded) it(`honors recorded decimal-tab compatibility: ${sample.name}`, async () => {
  const input = await fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const pdf = PdfDocument.load(await convert(input));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  let offset = 0;
  for (const span of sample.spans) {
    const glyphs = display.glyphs.slice(offset, offset + span.text.length);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), span.text);
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - span.x) < 0.2, `${span.text}: x=${glyphs[0]!.matrix[4]}, expected ${span.x}`);
    assert.ok(Math.abs(page.height - glyphs[0]!.baselineY - span.y) < 0.2, `${span.text}: baseline`);
    offset += span.text.length;
  }
  assert.equal(offset, display.glyphs.length);
  for (const glyph of display.glyphs) {
    assert.equal(glyph.fontSize, 18);
    assert.equal(glyph.fontName.split("+").at(-1), sample.font);
    for (const [component, expected] of [["r", 0x34], ["g", 0x66], ["b", 0xa3]] as const) assert.ok(Math.abs(glyph.color[component] * 255 - expected) < 0.01);
  }
});

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
for (const delimiter of [".", ",", ";"])
for (const field of ["12kg", "12 kg", `12kg${delimiter}34`])
it(`uses the exact ${delimiter} delimiter or field end for ${field} when compatibility is disabled`, async () => {
  const parts = readZipArchiveEntries(await fixture("arial-direct-suffix-false"));
  const content = new TextDecoder().decode(parts.get("content.xml")).replace("12kg", field.replace(" ", "<text:s/>"))
    .replace('style:char="."', `style:char="${delimiter}"`);
  parts.set("content.xml", new TextEncoder().encode(content));
  const pdf = PdfDocument.load(await convert(createStoredZipArchive(Object.fromEntries(parts))));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `First${field}Reset5.67Again890g`);
  const decimal = field.indexOf(delimiter), end = glyphs[5 + field.length - 1]!;
  const anchor = decimal < 0 ? end.matrix[4] + end.advanceWidth : glyphs[5 + decimal]!.matrix[4];
  assert.ok(Math.abs(anchor - 294.1) < 0.2, `field anchor ${anchor}, expected the 240pt stop`);
});
it("preserves ODT bytes and normalizes saved DOCX without losing typed tabs", async () => {
  const documents: Uint8Array[] = [];
  for (const flag of ["absent", "true", "false"]) {
    const input = await fixture(`arial-direct-suffix-${flag}`);
    assert.deepEqual(await convert(input, "odt"), input);
    const output = await convert(input, "docx"), parts = readZipArchiveEntries(output);
    const xml = parts.get("word/document.xml")!;
    const nodes = [...elements(parseXml(new TextDecoder().decode(xml)))];
    assert.equal(nodes.filter(node => node.localName === "p").length, 3);
    assert.equal(nodes.filter(node => node.localName === "tab").length, 6); // three stops and three text tabs
    assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "First12kgReset5.67Again890g");
    documents.push(xml);
  }
  assert.deepEqual(documents[1], documents[0]);
  assert.deepEqual(documents[2], documents[0]);
});

for (const failure of ["cancel", "output"] as const) it(`keeps false decimal-tab output atomic on ${failure}`, async () => {
  await convert(await fixture("arial-inherited-suffix-false"), "pdf", failure);
});
