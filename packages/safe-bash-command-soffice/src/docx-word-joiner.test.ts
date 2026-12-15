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
import wordJoinerReference from "./fixtures/docx-soft-hyphen/word-joiner.json" with {type: "json"};
import zeroWidthNoBreakReference from "./fixtures/docx-soft-hyphen/zero-width-no-break.json" with {type: "json"};
import softWordJoinerReference from "./fixtures/docx-soft-hyphen/soft-word-joiner.json" with {type: "json"};
import wordJoinerSpaceReference from "./fixtures/docx-soft-hyphen/word-joiner-space.json" with {type: "json"};

const reference = [...wordJoinerReference, ...zeroWidthNoBreakReference, ...softWordJoinerReference, ...wordJoinerSpaceReference];

// Recorded @matbee/libreoffice-converter 2.7.2 WASM; no live reference runtime.
const source = await readFile(new URL("./fixtures/docx-soft-hyphen/body.docx", import.meta.url));
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(sample.xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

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
if (["word-joiner-neighbor-09", "word-joiner-neighbor-29", "word-joiner-neighbor-49", "word-joiner-neighbor-01", "word-joiner-neighbor-21", "word-joiner-neighbor-41"].includes(sample.id) || route === "sync" || route === "async" || ["body-break-control-08", "body-joiner-boundary-06", "body-joiner-boundary-07", "body-break-control-03", "body-break-control-09", "body-joiner-boundary-08", "body-joiner-boundary-09"].includes(sample.id))
it(`preserves zero-width no-break layout: ${sample.id} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.replaceAll("\u00a0", " ").trim()), sample.lines.map(line => line.replaceAll("\u00a0", " ").trim()));
  const visible = glyphs.filter(glyph => glyph.unicode !== " " && glyph.unicode !== "\u00a0");
  const expectedVisible = sample.glyphs.filter(glyph => glyph[0] !== " " && glyph[0] !== "\u00a0");
  assert.equal(visible.length, expectedVisible.length);
  for (const [index, glyph] of visible.entries()) {
    const recorded = expectedVisible[index]!;
    assert.equal(glyph.unicode, recorded[0]);
    assert.equal(glyph.fontName.split("+").at(-1), recorded[1]);
    assert.equal(glyph.fontSize, recorded[2]);
    const origin = recorded[3] as number[];
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < (sample.mode === "nbsp" ? 0.1 : 0.06), `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
    // Recorded FEFF baselines differ from the retained font metrics; compare
    // zero advance and local breaks independently of that vertical placement.
    if (!sample.mode.startsWith("zwnbsp")) assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.001);
  }
});
for (const control of ["word joiner", "word joiner + space", "soft hyphen + word joiner", "FEFF"])
for (const failure of ["none", "input limit", "limit", "cancel", "storage"] as const)
it(`preserves ${control} source and output on ${failure}`, async t => {
  const sample = reference.find(sample => sample.id === (control === "word joiner + space" ? "word-joiner-neighbor-09" : control === "FEFF" ? "body-joiner-boundary-08" : control === "soft hyphen + word joiner" ? "word-joiner-neighbor-01" : "body-joiner-boundary-06"))!;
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
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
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

for (const control of ["&#8288;", "&#65279;"])
for (const route of ["sync", "async"] as const)
for (const [content, expected] of [
  ["&#8288;Keep Alpha-&#8288;&#8288;Beta&#8288;", ["Keep", "Alpha-Beta"]],
  ["Keep Alpha&#8288;&#8288;-Beta", ["Keep Alpha-", "Beta"]],
  ["Keep Alpha&#173;&#8288;Beta", control === "&#8288;" ? ["Keep Alpha-", "Beta"] : ["Keep", "AlphaBeta"]],
  ["Keep Alpha&#8288;&#173;Beta", ["Keep Alpha-", "Beta"]],
] as const)
it(`keeps local boundaries for repeated and adjacent controls: ${content} ${control} (${route})`, async () => {
  const sample = reference.find(sample => sample.id === "body-joiner-boundary-06")!;
  const glyphs = await convert(fixture({...sample, xml: sample.xml.replace("Keep Alpha-&#8288;Beta", content.replaceAll("&#8288;", control))}), route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trim()), expected);
});

for (const control of ["&#8288;", "&#65279;"])
for (const route of ["sync", "async", "file", "command"] as const)
for (const hyphen of ["-", "&#173;"])
it(`preserves ${hyphen}${control} across styled runs and UTF-8 chunks (${route})`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const sample = reference.find(sample => sample.id === "body-joiner-boundary-06")!;
  const properties = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
  const xml = sample.xml.replace("Keep Alpha-&#8288;Beta", `Keep Alpha${hyphen}</w:t></w:r><w:r>${properties}</w:rPr><w:t>${control}</w:t></w:r><w:r>${properties}<w:color w:val="008000"/></w:rPr><w:t>Beta`);
  const glyphs = await convert(fixture({...sample, xml}), route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trim()), hyphen === "-" ? ["Keep", "Alpha-Beta"] : control === "&#8288;" ? ["Keep Alpha-", "Beta"] : ["Keep", "AlphaBeta"]);
  for (const glyph of glyphs.slice(-4)) {
    assert.equal(glyph.color.r, 0); assert.equal(glyph.color.b, 0);
    assert.ok(Math.abs(glyph.color.g - 128 / 255) < 0.000001);
  }
});

for (const control of ["\u2060", "\ufeff"])
for (const format of ["txt", "odt"])
for (const hyphen of ["-", "\u00ad"])
it(`preserves literal U+${control.codePointAt(0)!.toString(16)} after ${hyphen} in ${format} exports`, async () => {
  const sample = reference.find(sample => sample.id === "body-joiner-boundary-06")!;
  const input = fixture({...sample, xml: sample.xml.replace("-&#8288;", `${hyphen}${control}`)}), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  if (format === "odt") {
    const content = readZipArchiveEntries(files.get("/input.odt")!).get("content.xml");
    function text(node: XmlElement): string {
      if (node.localName === "s") return " ";
      return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
    }
    assert.ok(text(parseXml(new TextDecoder().decode(content), {retainContent: true})).includes(`Keep Alpha${hyphen}${control}Beta`));
  } else assert.equal(new TextDecoder().decode(files.get("/input.txt")).trim(), `Keep Alpha${hyphen}${control}Beta`);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of wordJoinerSpaceReference.filter(sample => ["09", "11", "15", "17"].some(suffix => sample.id.endsWith(suffix))))
it(`preserves space neighbors across styled runs and UTF-8 chunks: ${sample.id} (${route})`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const properties = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr>';
  const xml = sample.xml.replaceAll("<w:t>", '<w:t xml:space="preserve">').replace("&#8288;", `</w:t></w:r><w:r>${properties}<w:t>&#8288;</w:t></w:r><w:r>${properties}<w:t xml:space="preserve">`)
    .replace("Beta", `</w:t></w:r><w:r>${properties}<w:t>Beta`);
  const glyphs = await convert(fixture({...sample, xml}), route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trim()), sample.lines.map(line => line.trim()));
});

for (const format of ["txt", "odt"])
it(`preserves word joiner before space in ${format} exports`, async () => {
  const sample = wordJoinerSpaceReference[0]!;
  const input = fixture(sample), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = format === "odt" ? readZipArchiveEntries(files.get("/input.odt")!).get("content.xml") : files.get("/input.txt");
  function text(node: XmlElement): string {
    if (node.localName === "s") return " ";
    return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  }
  const content = new TextDecoder().decode(output);
  assert.ok((format === "odt" ? text(parseXml(content, {retainContent: true})) : content).includes("Alpha\u2060 Beta"));
  assert.deepEqual(files.get("/input.docx"), input);
});
