import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import records from "./fixtures/docx-table-isolated-underline.json" with {type: "json"};

function input(family: string, host: string, kind: string, common = false, uniform = false, kerning = false) {
  const runs = (uniform ? ["xxxx"] : ["Before ", "HH HH", " After"])
    .map((text, index) => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="24"/>${kerning ? '<w:kern w:val="2"/>' : ""}${(uniform || index === 1 || common && index === 0) && kind !== "plain" ? `<w:u w:val="${kind}"/>` : ""}${common && index === 1 ? '<w:color w:val="CC0000"/>' : ""}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  const paragraph = `<w:p>${runs}</w:p>`;
  const body = host === "body" ? paragraph : `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl>`;
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "word/settings.xml": encode('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat></w:settings>'),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`)
  });
}

async function convert(bytes: Uint8Array, route: "command" | "sync") {
  const original = bytes.slice(), files = new Map([["/input.docx", bytes]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", bytes);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(value) {stderr += new TextDecoder().decode(value);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0);
  } finally {await fs.destroy();}
}

// Recorded actual LibreOffice WASM 24.8.8.0.0, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Local transforms are part of
// the reference: equivalent absolute endpoints lose high-resolution precision.
for (const route of ["command", "sync"] as const)
for (const record of records)
for (const host of ["body", "table"])
it(`matches isolated ${record.family} ${host} ${record.kind} underline (${route})`, async () => {
  const page = await convert(input(record.family, host, record.kind), route);
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const {glyphs, paths} = page.evaluateDisplayList();
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before HH HH After");
  assert.deepEqual(glyphs.filter(g => g.unicode !== " ").map(g => [g.unicode, +g.matrix[4].toFixed(3), +(page.height - g.baselineY).toFixed(3), g.fontName, g.fontSize]), record.glyphs);
  assert.equal(paths.length, record.lines.length);
  for (const [index, path] of paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.deepEqual([start.x, end.x, page.height - start.y, path.strokeWidth!].map(v => +v.toFixed(3)), record.lines[index]);
    assert.equal(start.y, end.y);
    const first = glyphs.find(g => g.unicode === "H")!;
    assert.ok(path.strokeMatrix);
    assert.deepEqual(path.strokeMatrix.map(v => +v.toFixed(6)), [1, 0, 0, 1, +first.matrix[4].toFixed(6), +first.baselineY.toFixed(6)]);
  }
  for (const [index, scale] of [2, 4, 8].entries())
    assert.equal(createHash("sha256").update(page.renderToBitmap({scale}).data).digest("hex"), record.pixels[index], `${scale * 72} DPI`);
});

for (const kind of ["single", "double"])
for (const selection of ["isolated", "uniform", "uniform unkerned"])
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps ${selection} table ${kind} output bounded and atomic on ${failure}`, async t => {
  const bytes = input("Arial", "table", kind, false, selection !== "isolated", selection === "uniform"), previous = new TextEncoder().encode("existing PDF");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  let painted = false, largestRead = 0, largestWrite = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, value: Uint8Array) {
    largestWrite = Math.max(largestWrite, value.length);
    if (new TextDecoder().decode(value).includes("/Embedded")) {
      await this.prepare(); painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("underline storage failed");
    }
    return write.call(this, position, value);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", bytes); await writeFuseFile(fs, "/input.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal, limits, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "PDF painting reached");
    assert.equal(scratch.size, 0); assert.ok(largestRead <= 16384); assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), bytes);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

for (const kind of ["single", "double"])
for (const selection of ["isolated", "uniform"])
it(`keeps ${selection} table ${kind} geometry across one-byte storage chunks`, async t => {
  const bytes = input("Arial", "table", kind, false, selection === "uniform"), whole = await convert(bytes, "command");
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
  const split = await convert(bytes, "command");
  assert.ok(chunks >= (selection === "uniform" ? 4 : 17));
  assert.deepEqual(split.evaluateDisplayList().paths, whole.evaluateDisplayList().paths);
  const glyphs = (page: typeof whole) => page.evaluateDisplayList().glyphs.map(g => [g.unicode, ...g.matrix.map(v => +v.toFixed(6)), g.fontName, g.fontSize]);
  assert.deepEqual(glyphs(split), glyphs(whole));
});

for (const route of ["command", "sync"] as const)
for (const kind of ["single", "double"])
it(`preserves common table ${kind} underline origins and widths (${route})`, async () => {
  const page = await convert(input("Arial", "table", kind, true), route);
  const {glyphs, paths} = page.evaluateDisplayList();
  const count = kind === "double" ? 2 : 1;
  assert.equal(paths.length, count * 2);
  for (const [index, path] of paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.deepEqual([start.x, end.x].map(v => +v.toFixed(3)), index < count ? [90, 128.688] : [128.7, 166.692]);
  }
  assert.equal(+glyphs.find(g => g.unicode === "H")!.matrix[4].toFixed(3), 128.8);
});

for (const route of ["command", "sync"] as const)
for (const common of [false, true])
it(`preserves kerned ${common ? "common" : "isolated"} table selection spans (${route})`, async () => {
  const {paths} = (await convert(input("Arial", "table", "single", common, false, true), route)).evaluateDisplayList();
  // Existing selection widths remain layout spans when kerning is enabled.
  assert.deepEqual(paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, 707.45); assert.equal(end.y, start.y);
    assert.equal(path.strokeWidth, 0.6);
    return [start.x, end.x].map(value => +value.toFixed(3));
  }), common ? [[90, 128.688], [128.7, 166.692]] : [[128.7, 166.692]]);
});
