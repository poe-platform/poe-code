import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import reference from "./fixtures/word-closing-punctuation/wasm-lines.json" with {type: "json"};

// Recorded WASM line partitions, not font-shape or vertical-metric parity.
for (const format of ["docx", "odt"])
for (const sample of reference.samples)
it(`keeps closing punctuation with preceding text: ${sample.name} (${format})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/word-closing-punctuation/${sample.name}.${format}`, import.meta.url)));
  const glyphs = await convert(input, format);
  const lines = new Map<number, string>();
  for (const glyph of glyphs!) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  // The reference adds a space after A; that independent extraction difference
  // is excluded only for the Latin boundary control.
  const clean = (line: string) => sample.name === "latin-control" ? line.replaceAll(" ", "") : line;
  assert.deepEqual([...lines.values()].map(clean), sample.lines.map(clean));
  assert.equal(glyphs!.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), sample.lines.join("").replaceAll(" ", ""));
});

for (const format of ["docx", "odt"])
it(`keeps closing punctuation across styles and single-byte stream chunks (${format})`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL(`./fixtures/word-closing-punctuation/comma.${format}`, import.meta.url))));
  const name = format === "docx" ? "word/document.xml" : "content.xml";
  let xml = new TextDecoder().decode(entries.get(name));
  if (format === "docx") {
    const properties = xml.slice(xml.indexOf("<w:rPr>"), xml.indexOf("</w:rPr>") + 8);
    const start = xml.indexOf("<w:r>"), end = xml.indexOf("</w:r>") + 6;
    const runs = ["中文中文", "中", "、", "中文"].map((text, i) => `<w:r>${properties.replace("</w:rPr>", `<w:color w:val="${i % 2 ? "008000" : "000000"}"/></w:rPr>`)}<w:t>${text}</w:t></w:r>`).join("");
    xml = xml.slice(0, start) + runs + xml.slice(end);
  } else xml = xml.replace("中文中文中、中文", '中文中文</text:span><text:span text:style-name="T1">中</text:span><text:span text:style-name="T1">、</text:span><text:span text:style-name="T1">中文');
  entries.set(name, new TextEncoder().encode(xml));
  const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), format);
  const lines = new Map<number, string>();
  for (const glyph of glyphs!) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], reference.samples[0]!.lines);
});

for (const width of [81, 141])
it(`fits closing punctuation to a ${width}pt text area`, async () => {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/word-closing-punctuation/comma.docx", import.meta.url))));
  const xml = new TextDecoder().decode(entries.get("word/document.xml")).replace('w:w="4900"', `w:w="${(144 + width) * 20}"`);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), "docx");
  const lines = new Map<number, string>();
  for (const glyph of glyphs!) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], width === 81 ? ["中文中文", "中、中文"] : ["中文中文中、中", "文"]);
});

for (const failure of ["cancellation", "output limit"] as const)
it(`preserves closing-punctuation output on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/word-closing-punctuation/comma.docx", import.meta.url)));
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
