import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import reference from "./fixtures/word-opening-punctuation/wasm-lines.json" with {type: "json"};

// Recorded WASM line partitions, not font-shape or vertical-metric parity.
for (const format of ["docx", "odt"])
for (const sample of reference.samples)
it(`keeps opening punctuation with following text: ${sample.name} (${format})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/word-opening-punctuation/${sample.name}.${format}`, import.meta.url)));
  const glyphs = await convert(input, format);
  const lines = new Map<number, string>();
  for (const glyph of glyphs!) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], sample.lines);
  assert.equal(glyphs!.map(glyph => glyph.unicode).join(""), sample.lines.join(""));
});

for (const format of ["docx", "odt"])
it(`keeps opening punctuation across styles and single-byte stream chunks (${format})`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL(`./fixtures/word-opening-punctuation/paren.${format}`, import.meta.url))));
  const name = format === "docx" ? "word/document.xml" : "content.xml";
  let xml = new TextDecoder().decode(entries.get(name));
  if (format === "docx") {
    const properties = xml.slice(xml.indexOf("<w:rPr>"), xml.indexOf("</w:rPr>") + 8);
    const start = xml.indexOf("<w:r>"), end = xml.indexOf("</w:r>") + 6;
    const runs = ["中文中文", "（", "中", "文中"].map((text, i) => `<w:r>${properties.replace("</w:rPr>", `<w:color w:val="${i % 2 ? "008000" : "000000"}"/></w:rPr>`)}<w:t>${text}</w:t></w:r>`).join("");
    xml = xml.slice(0, start) + runs + xml.slice(end);
  } else {
    const start = xml.indexOf('<style:style style:name="T1"'), end = xml.indexOf("</style:style>", start) + 14;
    const style = xml.slice(start, end).replace('style:name="T1"', 'style:name="T2"').replace("<style:text-properties ", '<style:text-properties fo:color="#008000" ');
    xml = xml.replace("</office:automatic-styles>", style + "</office:automatic-styles>")
      .replace("中文中文（中文中", '中文中文</text:span><text:span text:style-name="T2">（</text:span><text:span text:style-name="T1">中</text:span><text:span text:style-name="T2">文中');
  }
  entries.set(name, new TextEncoder().encode(xml));
  const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), format);
  const lines = new Map<number, string>();
  for (const glyph of glyphs!) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], reference.samples[0]!.lines);
});

for (const failure of ["cancellation", "output limit"] as const)
it(`preserves opening-punctuation output on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/word-opening-punctuation/paren.docx", import.meta.url)));
  await convert(input, "docx", failure);
});

async function convert(input: Uint8Array, format: string, failure?: "cancellation" | "output limit") {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, `/input.${format}`, input);
    const previous = Uint8Array.of(1, 2, 3);
    if (failure) await writeFuseFile(fs, "/input.pdf", previous);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
    fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
    const controller = new AbortController();
    let stderr = "";
    const execute = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", `/input.${format}`]),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort();}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else assert.equal((await execute()).exitCode, 0, stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.pdf"].sort());
    if (failure) {assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous); return;}
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
