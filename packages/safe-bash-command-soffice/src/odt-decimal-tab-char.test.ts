import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-decimal-tab-char/expected.json" with {type: "json"};

async function convert(input: Uint8Array, format = "pdf", extension = "odt", failure?: "output" | "cancel") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = Uint8Array.of(1, 2, 3), reason = new Error("cancel decimal tab PDF");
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
    const limits = failure === "output" ? {maxOutputBytes: 10} : {};
    const execute = async () => failure ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io});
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

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

// Exact inputs and compact field origins from @matbee/libreoffice-converter
// 2.7.2 WASM, with Arial, Times New Roman and Courier New. Direct PDF honors
// comma delimiters; saved DOCX normalizes them to ordinary decimal stops.
for (const sample of recorded) it(`matches recorded ODT decimal anchors: ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-decimal-tab-char/${sample.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = PdfDocument.load(await convert(input));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.lines.map(line => line.text).join(""));
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 3);
  assert.ok(glyphs.every(g => g.fontSize === 18));
  const font = sample.font === "Arial" ? "LiberationSans" : sample.font === "Times New Roman" ? "LiberationSerif" : "LiberationMono";
  assert.ok(glyphs.every(g => g.fontName.split("+").at(-1) === font));
  assert.ok(glyphs.every(g => Math.round(g.color.r * 255) === 0x34 && Math.round(g.color.g * 255) === 0x66 && Math.round(g.color.b * 255) === 0xa3));
  let offset = 0;
  for (const line of sample.lines) {
    // Existing PDF font substitution/device rounding differs by <0.2pt.
    assert.ok(Math.abs(glyphs[offset]!.matrix[4] - line.x) < 0.2, `${line.text}: ${glyphs[offset]!.matrix[4]} != ${line.x}`);
    offset += line.text.length;
  }
});

for (const scope of ["direct", "inherited"]) it(`keeps ${scope} comma stops editable and normalized in DOCX`, async () => {
  const outputs: Uint8Array[] = [];
  for (const delimiter of ["comma", "dot"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-decimal-tab-char/odt-decimal-tab-char-arial-${scope}-${delimiter}.odt`, import.meta.url)));
    const output = await convert(input, "docx");
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
    const paragraphs = [...elements(document)].filter(node => node.localName === "p");
    assert.equal(paragraphs.length, 3);
    for (const paragraph of paragraphs) {
      const tabs = [...elements(paragraph)].filter(node => node.localName === "tab");
      assert.equal(tabs.filter(node => node.attributes.length === 0).length, 1);
      assert.ok(tabs.some(node => node.attributes.some(attr => attr.localName === "val" && attr.value === "decimal")));
    }
    outputs.push(await convert(output, "pdf", "docx"));
  }
  assert.deepEqual(PdfDocument.load(outputs[0]!).getPage(0).evaluateDisplayList().glyphs,
    PdfDocument.load(outputs[1]!).getPage(0).evaluateDisplayList().glyphs);
});

it("selects the delimiter by stop position across styled runs, words and hard breaks", async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content><office:automatic-styles>
    <style:style style:name="P" style:family="paragraph"><style:paragraph-properties><style:tab-stops>
      <style:tab-stop style:position="120pt" style:type="char" style:char=","/>
      <style:tab-stop style:position="240pt" style:type="char" style:char="."/>
      <style:tab-stop style:position="360pt" style:type="char" style:char=";"/>
    </style:tab-stops></style:paragraph-properties></style:style>
    <style:style style:name="B" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
    </office:automatic-styles><office:body><office:text><text:p text:style-name="P">A<text:tab/>prefix <text:span text:style-name="B">12</text:span>,34<text:tab/>1,234.56<text:tab/>89.01;23<text:line-break/>A<text:tab/>12,34</text:p>
    <text:p text:style-name="P">${"W".repeat(18)}<text:tab/>1,234.56</text:p></office:text></office:body></office:document-content>`)});
  const glyphs = PdfDocument.load(await convert(input)).getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  const origin = glyphs[0]!.matrix[4];
  const anchors = [text.indexOf(","), text.indexOf("."), text.indexOf(".", text.indexOf(".") + 1), text.indexOf(",", text.indexOf("23A")), text.lastIndexOf(".")];
  for (const [i, stop] of [120, 240, 360, 120, 240].entries())
    assert.ok(Math.abs(glyphs[anchors[i]!]!.matrix[4] - origin - stop) < 0.1, `stop ${stop}: ${glyphs[anchors[i]!]!.matrix[4] - origin}`);
});

for (const failure of ["output", "cancel"] as const) it(`keeps decimal-tab source and previous PDF atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-decimal-tab-char/odt-decimal-tab-char-natural-arial-comma.odt", import.meta.url)));
  await convert(input, "pdf", "odt", failure);
});
