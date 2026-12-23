import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import recorded from "./fixtures/odt-tab-wrap/recorded.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The exact ODT inputs cover
// 198pt + 54pt exact fit, one-twip overflow, 12/36pt restart stops, and
// sole stops that require a tab-only continuation before the value.
// 0.2pt allows the existing PDF origin difference; line counts stay exact.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-tab-wrap/${name}.odt`, import.meta.url)));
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

for (const sample of recorded) it(`retains the tab through recorded line restarts: ${sample.name}`, async () => {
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

it("preserves the source ODT and its semantic tabs verbatim", async () => {
  const input = await fixture("odt-first-left-tab-wrap-left-200");
  assert.deepEqual(await convert(input, "odt"), input);
});
for (const failure of ["cancel", "output"] as const) it(`keeps tab-wrap output atomic on ${failure}`, async () => {
  await convert(await fixture("odt-first-left-tab-wrap-left-200"), "pdf", failure);
});

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
for (const name of ["odt-tab-wrap-restart-target200-first12", "odt-first-left-tab-wrap-left-200"])
it(`keeps three paragraphs and typed tabs in saved DOCX: ${name}`, async () => {
  const parts = readZipArchiveEntries(await convert(await fixture(name), "docx"));
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  assert.equal(nodes.filter(node => node.localName === "p").length, 3);
  assert.equal(nodes.filter(node => node.localName === "tab" && !node.attributes.length).length, 3);
  assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "First12.34Reset56.78Again90.12");
});
