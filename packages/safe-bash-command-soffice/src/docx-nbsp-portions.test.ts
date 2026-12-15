import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-soft-hyphen/nbsp-portions.json" with {type: "json"};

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
if (route === "sync" || route === "file" || sample.id === "body-nbsp-portions-03")
it(`rounds nonbreaking-space portions: ${sample.id} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    // Courier's NBSP Unicode mapping is independent of its correct geometry.
    assert.equal(glyph.unicode.replaceAll("\u00a0", " "), expected.text.replaceAll("\u00a0", " "));
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.002, `glyph ${index}: x ${glyph.matrix[4]}, expected ${expected.x}`);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.002, `glyph ${index}: y ${glyph.baselineY}, expected ${expected.y}`);
  }
});

for (const failure of ["none", "input limit", "limit", "cancel", "storage"] as const)
it(`preserves nonbreaking space source and output on ${failure}`, async t => {
  const sample = reference[0]!;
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

for (const route of ["sync", "file"] as const)
it(`preserves nonbreaking-space boundaries across identical XML runs and UTF-8 chunks (${route})`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const sample = reference[0]!;
  const original = await convert(fixture(sample), route);
  const properties = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr>';
  const split = `</w:t></w:r><w:r>${properties}<w:t xml:space="preserve">`;
  const xml = sample.xml.replace("Keep Alpha", `Keep Al${split}pha`).replace("&#160;", `${split}&#160;${split}`);
  assert.notEqual(xml, sample.xml);
  const glyphs = await convert(fixture({...sample, xml}), route);
  assert.deepEqual(glyphs, original);
});

for (const format of ["txt", "odt"])
it(`preserves nonbreaking spaces in ${format} exports`, async () => {
  const input = fixture(reference[0]!), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = format === "odt" ? readZipArchiveEntries(files.get("/input.odt")!).get("content.xml") : files.get("/input.txt");
  function text(node: XmlElement): string {
    if (node.localName === "s") return " ";
    return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  }
  const content = new TextDecoder().decode(output);
  assert.ok((format === "odt" ? text(parseXml(content, {retainContent: true})) : content).includes("Keep Alpha\u00a0Beta"));
  assert.deepEqual(files.get("/input.docx"), input);
});
