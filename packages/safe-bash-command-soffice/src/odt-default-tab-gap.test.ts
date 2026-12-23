import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-default-tab-gap/expected.json" with {type: "json"};

async function convert(input: Uint8Array, format = "pdf", extension = "odt", failure?: "output" | "cancel") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = Uint8Array.of(1, 2, 3), reason = new Error("cancel automatic tab PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "cancel") controller.abort(reason); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, `/input.${extension}`, input);
    await writeFuseFile(backing, `/input.${format}`, previous);
    let diagnostic = "";
    const args = ["--headless", "--convert-to", format, `/input.${extension}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const execute = async () => failure ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal,
      limits: failure === "output" ? {maxOutputBytes: 10} : {}, ...io})
      : createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, error => failure === "cancel" ? error === reason : error instanceof RangeError);
    else assert.equal((await execute()).exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(backing, `/input.${extension}`), input);
    assert.equal((await readFuseDirectory(backing, "/")).length, 2);
    assert.equal(scratch.size, 0);
    const output = await readFuseFile(backing, `/input.${format}`);
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally {await backing.destroy();}
}

// Exact inputs and relative glyph origins recorded with
// @matbee/libreoffice-converter 2.7.2 WASM, Courier New 18pt.
// Only automatic fallback gaps <= 2.5pt skip a stop with compatibility disabled.
// First stored stops and authored stops still accept these short gaps.
for (const sample of recorded) it(`matches recorded ODT automatic tab gaps: ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-default-tab-gap/${sample.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = PdfDocument.load(await convert(input));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const rows = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.deepEqual(rows.map(row => row.map(g => g.unicode).join("")), sample.lines.map(line => line.text.replace("\t", "")));
  assert.ok(glyphs.every(g => g.fontSize === 18 && g.fontName === "LiberationMono"));
  assert.ok(glyphs.every(g => Math.round(g.color.r * 255) === 0x34 && Math.round(g.color.g * 255) === 0x66 && Math.round(g.color.b * 255) === 0xa3));
  for (const [index, row] of rows.entries()) {
    const actual = row.at(-1)!.matrix[4] - row[0]!.matrix[4];
    // Compare relative anchors: Writer's body origin differs by 0.1pt.
    assert.ok(Math.abs(actual - sample.lines[index]!.relativeX) < 0.051, `${sample.lines[index]!.text}: ${actual} != ${sample.lines[index]!.relativeX}`);
  }
});

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;

for (const kind of ["fallback", "explicit"]) it(`preserves normalized editable DOCX ${kind} tabs for every compatibility setting`, async () => {
  const outputs: Uint8Array[] = [];
  for (const setting of ["absent", "true", "false"]) {
    const sample = recorded.find(sample => sample.kind === kind && sample.interval === 33.5 && sample.setting === setting)!;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-default-tab-gap/${sample.file}`, import.meta.url)));
    const output = await convert(input, "docx"), parts = readZipArchiveEntries(output);
    const nodes = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name))))];
    assert.equal(attribute(nodes("word/settings.xml").find(node => node.localName === "defaultTabStop")!, "val"), "670");
    const paragraphs = nodes("word/document.xml").filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(node => node.localName === "r").flatMap(run => run.children)
      .map(node => node.localName === "tab" ? "\t" : node.text).join("")), sample.lines.map(line => line.text));
    for (const paragraph of paragraphs) {
      const tabs = [...elements(paragraph)].filter(node => node.localName === "tab");
      assert.equal(tabs.filter(node => node.attributes.length === 0).length, 1);
      assert.deepEqual(tabs.filter(node => attribute(node, "pos")).map(node => [attribute(node, "val"), attribute(node, "pos")]), kind === "explicit" ? [["left", "1340"]] : []);
    }
    outputs.push(await convert(output, "pdf", "docx"));
  }
  const glyphs = outputs.map(output => PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs);
  assert.deepEqual(glyphs[0], glyphs[1]);
  assert.deepEqual(glyphs[1], glyphs[2]);
  const rows = [...new Set(glyphs[0]!.map(g => g.baselineY))].map(y => glyphs[0]!.filter(g => g.baselineY === y));
  assert.deepEqual(rows.map(row => Math.round((row.at(-1)!.matrix[4] - row[0]!.matrix[4]) * 20) / 20), kind === "explicit" ? [67, 67, 67] : [67, 33.5, 67]);
});

for (const failure of ["output", "cancel"] as const) it(`keeps automatic-tab source and previous PDF atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-default-tab-gap/odt-default-tab-fallback-gap-33p5-false.odt", import.meta.url)));
  await convert(input, "pdf", "odt", failure);
});
