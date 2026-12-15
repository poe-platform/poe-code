import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import reference from "./fixtures/docx-typographic-spaces.json" with {type: "json"};
import courierSpaces from "./fixtures/docx-courier-synthetic-spaces.json" with {type: "json"};
import crossParagraph from "./fixtures/docx-courier-cross-paragraph.json" with {type: "json"};
import boundaries from "./fixtures/docx-courier-space-boundaries.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM; no live reference runtime.
const source = await readFile(new URL("./fixtures/docx-soft-hyphen/body.docx", import.meta.url));
function fixture(sample: {xml: string}) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(sample.xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of [...boundaries, ...crossParagraph])
if (route === "sync" || crossParagraph.includes(sample) && route === "async" || sample.id === "courier-cross-paragraph-leading-08" || sample.id === "courier-actualtext-position-35")
it(`matches Courier blank reuse boundaries: ${sample.id} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), crossParagraph.includes(sample) ? sample.text : sample.text.trimEnd());
  const visible = glyphs.filter(glyph => glyph.unicode.trim());
  assert.equal(visible.length, sample.glyphs.length);
  for (const [index, glyph] of visible.entries()) {
    const [character, font, size, origin] = sample.glyphs[index]!;
    assert.equal(glyph.unicode, character);
    assert.equal(glyph.fontName.split("+").at(-1), font);
    assert.equal(glyph.fontSize, size);
    const [x, y] = origin as number[];
    assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.00015, `${sample.id} glyph ${index}: ${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - y!) < 0.00015);
  }
});

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of courierSpaces)
if (route === "sync" || sample.id === "courier-space-runs-25")
it(`matches Courier synthetic blank glyph positioning: ${sample.id} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text.endsWith(" ") ? sample.text.slice(0, -1) : sample.text);
  const visible = glyphs.filter(glyph => glyph.unicode === "A" || glyph.unicode === "Z");
  assert.equal(visible.length, sample.glyphs.length);
  for (const [index, glyph] of visible.entries()) {
    const [character, font, size, origin] = sample.glyphs[index]!;
    assert.equal(glyph.unicode, character);
    assert.equal(glyph.fontName.split("+").at(-1), font);
    assert.equal(glyph.fontSize, size);
    const [x, y] = origin as number[];
    assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.0001, `${sample.id} ${character}: ${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - y!) < 0.0001);
  }
});

async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of reference)
if (route === "sync" || route === "async" || ["body-typographic-space-02", "body-typographic-space-06", "body-typographic-space-21", "body-typographic-space-04", "body-typographic-space-24"].includes(sample.id))
it(`preserves typographic space advances and breaks: ${sample.id} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  // Courier's reference ActualText can include an inferred ASCII blank. Compare
  // authored non-ASCII spaces, visible glyph origins and line membership instead.
  const meaningful = (value: string) => value !== " " && value !== "\u00a0";
  const actual = glyphs.filter(glyph => meaningful(glyph.unicode));
  const expected = sample.glyphs.filter(glyph => meaningful(glyph[0] as string));

  const lines = new Map<number, string>();
  for (const glyph of actual) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], sample.lines.map(line => [...line].filter(meaningful).join("")));
  const spaceWidth = sample.mode === "en-space" ? 6 : sample.mode === "em-space" ? 12 : sample.mode === "thin-space" ? 2.4 : sample.mode === "narrow-nbsp" ? sample.family === "Courier New" ? 3.6 : 2.4 : undefined;
  if (spaceWidth !== undefined) {
    const spaces = glyphs.filter(glyph => ["\u2002", "\u2003", "\u2009", "\u202f"].includes(glyph.unicode));
    assert.equal(spaces.length, 1);
    assert.ok(Math.abs(spaces[0]!.advanceWidth - spaceWidth) < 0.001);
    assert.equal(spaces[0]!.fontName.split("+").at(-1), sample.glyphs[0]![1]);
  }
  const painted = sample.family === "Courier New" ? actual.filter(glyph => !["\u2002", "\u2003", "\u2009", "\u202f"].includes(glyph.unicode)) : actual;
  assert.equal(painted.length, expected.length);
  for (const [index, glyph] of painted.entries()) {
    const recorded = expected[index]!;
    assert.equal(glyph.unicode, recorded[0]);
    assert.equal(glyph.fontName.split("+").at(-1), recorded[1]);
    assert.equal(glyph.fontSize, recorded[2]);
    const origin = recorded[3] as number[];
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.1, `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
  }
});
for (const [family, mode] of [["Arial", "em-space"], ["Arial", "narrow-nbsp"], ["Courier New", "em-space"]])
for (const failure of ["none", "input limit", "limit", "cancel", "storage"] as const)
it(`preserves ${family} ${mode} source and output on ${failure}`, async t => {
  const sample = reference.find(sample => sample.family === family && sample.mode === mode && sample.layout === "wide")!;
  const input = fixture(sample), backing = createMemoryFuseFileSystem();
  const scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(family === "Courier New" ? "LiberationMono" : "LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}},
      signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : failure === "input limit" ? {maxInputBytes: 1} : {}
    });
    if (failure === "storage" || failure === "none") assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.equal(injected, failure !== "input limit");
    assert.equal(scratch.size, 0, "temporary handles released");
    assert.ok(largestRead <= 16384);
    assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});


for (const route of ["sync", "async"] as const)
it(`preserves consecutive, leading and trailing spaces across runs and UTF-8 chunks (${route})`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const sample = reference.find(sample => sample.id === "body-typographic-space-17")!;
  const properties = '<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/></w:rPr>';
  const content = "\u2002A\u202f\u202fB\u2002\u2003\u2009C\u2009";
  const runs = [...content].join(`</w:t></w:r><w:r>${properties}<w:t>`);
  const glyphs = await convert(fixture({...sample, xml: sample.xml.replace("Keep Alpha&#8194;Beta", runs)}), route);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), content);
  assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
  const advances = [6, 7.2, 3.6, 3.6, 7.2, 6, 12, 2.4, 7.2];
  for (let index = 0; index < advances.length; index++) {
    // Nominal widths remain independent of the cumulative paint adjustments.
    assert.ok(Math.abs(glyphs[index]!.advanceWidth - advances[index]!) < 0.001);
  }
});

for (const format of ["txt", "odt"])
it(`preserves authored typographic spaces in ${format} exports`, async () => {
  const sample = reference[0]!;
  const content = "Keep Alpha\u2002\u2003\u2009\u202fBeta";
  const input = fixture({...sample, xml: sample.xml.replace("Keep Alpha&#8194;Beta", content)}), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  if (format === "odt") {
    const document = readZipArchiveEntries(files.get("/input.odt")!).get("content.xml");
    function text(node: XmlElement): string {
      if (node.localName === "s") return " ";
      return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
    }
    assert.ok(text(parseXml(new TextDecoder().decode(document), {retainContent: true})).includes(content));
  } else assert.equal(new TextDecoder().decode(files.get("/input.txt")).trim(), content);
  assert.deepEqual(files.get("/input.docx"), input);
});
