import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import reference from "./fixtures/docx-table-device-advances.json" with {type: "json"};

const source = await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url));
async function convert(xml: string, route: "command" | "sync") {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [612, 792]);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// The exact body controls were recorded through the command painter.
// Table origins are checked through both independent painters.
for (const route of ["command", "sync"] as const)
for (const sample of reference.samples.filter(sample => route === "command" || !sample.name.startsWith("body-")))
it(`uses recorded Writer device origins: ${sample.name} (${route})`, async () => {
  const {glyphs} = await convert(sample.xml, route);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, expected] of sample.glyphs.entries()) {
    const glyph = glyphs[index]!;
    assert.equal(glyph.unicode, expected.char);
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - expected.origin[0]!) < 0.0001,
      `glyph ${index}: x=${glyph.matrix[4]}, expected ${expected.origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.origin[1]!) < 0.0001);
  }
});

for (const route of ["command", "sync"] as const)
for (const name of ["tracking-8-20-center", "ordinary--40-center"])
it(`keeps device advances across equal XML runs and byte chunks: ${name} (${route})`, async t => {
  const sample = reference.samples.find(sample => sample.name === name)!;
  const whole = await convert(sample.xml, route);
  const table = RetainedOfficeBlocks.prototype.table;
  let chunks = 0;
  t.mock.method(RetainedOfficeBlocks.prototype, "table", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof table>) {
    const retained = await table.call(this, ...args);
    if (!retained?.paragraphs) return retained;
    const paragraphs = retained.paragraphs.bind(retained);
    return {...retained, async *paragraphs(...args: Parameters<typeof paragraphs>) {
      for await (const paragraph of paragraphs(...args)) yield {...paragraph, text: (async function*() {
        for await (const bytes of paragraph.text) for (const byte of bytes) {chunks++; yield Uint8Array.of(byte);}
      })()};
    }};
  });
  const properties = sample.xml.slice(sample.xml.indexOf("<w:rPr>"), sample.xml.indexOf("</w:rPr>") + "</w:rPr>".length);
  const boundary = `</w:t></w:r><w:r>${properties}<w:t xml:space="preserve">`;
  const split = await convert(sample.xml.replace("HH HH", `H${boundary}H${boundary} ${boundary}H${boundary}H`), route);
  if (route === "command") assert.ok(chunks >= 5);
  for (const [index, glyph] of split.glyphs.entries()) {
    assert.equal(glyph.unicode, whole.glyphs[index]!.unicode);
    assert.ok(Math.abs(glyph.matrix[4] - whole.glyphs[index]!.matrix[4]) < 0.0001);
    assert.equal(glyph.baselineY, whole.glyphs[index]!.baselineY);
  }
  assert.deepEqual(split.paths, whole.paths);
});
