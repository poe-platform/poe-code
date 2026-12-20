import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import records from "./fixtures/docx-zero-spacing.json" with {type: "json"};

function input(family: string, host: string, spacing: number | null, split = false) {
  const runs = (split ? ["Before ", "HH ", "HH", " After"] : ["Before ", "HH HH", " After"])
    .map((text, index, all) => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="24"/>${index > 0 && index < all.length - 1 && spacing !== null ? `<w:spacing w:val="${spacing}"/>` : ""}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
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
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The same documents distinguish
// absent tracking from an authored zero without changing numerical advances.
for (const route of ["command", "sync"] as const)
for (const record of records)
for (const host of ["body", "table"])
it(`preserves authored spacing ${record.spacing} in ${record.family} ${host} (${route})`, async () => {
  const page = await convert(input(record.family, host, record.spacing), route);
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const {glyphs, paths} = page.evaluateDisplayList();
  assert.equal(paths.length, 0);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before HH HH After");
  assert.deepEqual(glyphs.filter(g => g.unicode !== " ").map(g => [g.unicode, +g.matrix[4].toFixed(3), +(page.height - g.baselineY).toFixed(3), g.fontName, g.fontSize]), record.glyphs);
  for (const [index, scale] of [2, 4, 8].entries())
    assert.equal(createHash("sha256").update(page.renderToBitmap({scale}).data).digest("hex"), record.pixels[index], `${scale * 72} DPI`);
});

for (const host of ["body", "table"])
for (const spacing of [null, 0, 20, -20])
it(`keeps identical spacing ${spacing} runs continuous in ${host}`, async () => {
  const merged = await convert(input("Arial", host, spacing), "command");
  const split = await convert(input("Arial", host, spacing, true), "command");
  const glyphs = (page: typeof merged) => page.evaluateDisplayList().glyphs.map(g => [g.unicode, ...g.matrix.map(value => +value.toFixed(6)), +g.advanceWidth.toFixed(6), g.fontName, g.fontSize]);
  assert.deepEqual(glyphs(split), glyphs(merged));
});

for (const host of ["body", "table"])
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps authored zero ${host} output bounded and atomic on ${failure}`, async t => {
  const bytes = input("Arial", host, 0), previous = new TextEncoder().encode("existing PDF");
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
      if (failure === "storage") throw new Error("spacing storage failed");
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

for (const host of ["body", "table"])
it(`preserves the minimum signed character spacing in ${host}`, async () => {
  const bytes = input("Arial", host, -2147483648);
  const retained = await convert(bytes, "command"), buffered = await convert(bytes, "sync");
  const glyphs = (page: typeof retained) => page.evaluateDisplayList().glyphs.map(g => [g.unicode, ...g.matrix.map(value => +value.toFixed(6)), +g.advanceWidth.toFixed(6), g.fontName, g.fontSize]);
  assert.deepEqual(glyphs(retained), glyphs(buffered));
});
