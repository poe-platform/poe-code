import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import reference from "./fixtures/docx-table-pair-kerning/reference.json" with {type: "json"};

async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = Uint8Array.from(input), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(Uint8Array.from(input), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const display = page.evaluateDisplayList();
    assert.deepEqual(display.paths, []);
    assert.deepEqual(display.images, []);
    return display.glyphs.map(g => ({text: g.unicode, x: g.matrix[4], y: page.height - g.baselineY, font: g.fontName, size: g.fontSize}));
  } finally {await fs.destroy();}
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 / WASM 24.8.8;
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live oracle in tests.
for (const route of ["command", "sync"] as const) {
  for (const sample of reference) it(`matches table pair origins: ${sample.input} (${route})`, async () => {
    const input = await readFile(new URL(`./fixtures/docx-table-pair-kerning/${sample.input}`, import.meta.url));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const glyphs = await convert(input, route);
    assert.equal(glyphs.length, sample.glyphs.length);
    for (const [i, glyph] of glyphs.entries()) {
      const [text, origin] = sample.glyphs[i]! as [string, number[]];
      assert.equal(glyph.text, text);
      assert.equal(glyph.font, sample.input.startsWith("Arial") ? "LiberationSans-Bold" : "Carlito-Bold");
      assert.equal(glyph.size, 11);
      assert.ok(Math.abs(glyph.x - origin[0]!) < 0.0001, `${i}: ${glyph.x}, expected ${origin[0]}`);
      assert.ok(Math.abs(glyph.y - origin[1]!) < 0.0001);
    }
  });
}

const encode = (text: string) => new TextEncoder().encode(text);
function run(text: string, kern = 1, color = "000000", font = "Arial") {
  return `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="22"/><w:b/><w:kern w:val="${kern}"/><w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
}
function table(runs: string, width = 2880, alignment = "left") {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>
    <w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr>${runs}</w:p></w:tc></w:tr></w:tbl>
    <w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
}
for (const route of ["command", "sync"] as const) {
  for (const alignment of ["left", "right"]) it(`keeps pair context across equivalent runs only (${route}, ${alignment})`, async () => {
    const whole = await convert(table(run("AVATAR"), 2880, alignment), route);
    const split = await convert(table([..."AVATAR"].map(c => run(c)).join(""), 2880, alignment), route);
    assert.deepEqual(split.map(g => ({...g, x: Number(g.x.toFixed(6))})), whole.map(g => ({...g, x: Number(g.x.toFixed(6))})));
    for (const font of ["Arial", "Calibri"]) {
      const boundary = await convert(table(run("A") + run("V", 1, "FF0000", font), 2880, alignment), route);
      const disabled = await convert(table(run("A", 0) + run("V", 0, "FF0000", font), 2880, alignment), route);
      assert.deepEqual(boundary, disabled);
      assert.ok(boundary[1]!.x - boundary[0]!.x > whole[1]!.x - whole[0]!.x + 0.7);
    }
  });
  it(`fits contracted pairs and resets them at hard wraps (${route})`, async () => {
    const enabled = await convert(table(run("AVAV"), 300), route);
    const disabled = await convert(table(run("AVAV", 0), 300), route);
    const lines = (glyphs: typeof enabled) => [...new Set(glyphs.map(g => g.y))].map(y => glyphs.filter(g => g.y === y));
    assert.deepEqual(lines(enabled).map(line => line.map(g => g.text).join("")), ["AV", "AV"]);
    assert.deepEqual(lines(disabled).map(line => line.map(g => g.text).join("")), ["A", "V", "A", "V"]);
    assert.equal(enabled[0]!.x, enabled[2]!.x);
    assert.equal(enabled[1]!.x, enabled[3]!.x);
  });
}

it("retains pair context across one-byte table storage chunks", async t => {
  const input = table(run("AVATAR WAVE"), 2880, "right"), whole = await convert(input, "command");
  const tableReader = RetainedOfficeBlocks.prototype.table;
  let chunks = 0;
  t.mock.method(RetainedOfficeBlocks.prototype, "table", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof tableReader>) {
    const retained = await tableReader.call(this, ...args);
    if (!retained?.paragraphs) return retained;
    const paragraphs = retained.paragraphs.bind(retained);
    return {...retained, async *paragraphs(...args: Parameters<typeof paragraphs>) {
      for await (const paragraph of paragraphs(...args)) yield {...paragraph, text: (async function*() {
        for await (const bytes of paragraph.text) for (const byte of bytes) {chunks++; yield Uint8Array.of(byte);}
      })()};
    }};
  });
  const split = await convert(input, "command");
  assert.ok(chunks >= 11);
  assert.equal(split.length, whole.length);
  for (const [i, glyph] of split.entries()) {
    assert.equal(glyph.text, whole[i]!.text);
    assert.equal(glyph.y, whole[i]!.y);
    assert.ok(Math.abs(glyph.x - whole[i]!.x) < 0.0001);
  }
});

for (const failure of ["none", "input limit", "output limit", "cancel", "storage"] as const)
it(`bounds kerned table storage and preserves atomic output on ${failure}`, async t => {
  const input = table(run("AVATAR WAVE"), 2880, "right"), backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0, injected = false;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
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
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 1000} : failure === "input limit" ? {maxInputBytes: 1} : {}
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

for (const route of ["command", "sync"] as const) {
  it(`preserves word wrapping and next-line origins with table pairs (${route})`, async () => {
    const enabled = await convert(table(run("AVATAR WAVE AVATAR"), 1600), route);
    const disabled = await convert(table(run("AVATAR WAVE AVATAR", 0), 1600), route);
    const lines = (glyphs: typeof enabled) => [...new Set(glyphs.map(g => g.y))].map(y => glyphs.filter(g => g.y === y));
    const actual = lines(enabled);
    assert.deepEqual(actual.map(line => line.map(g => g.text).join("")), ["AVATAR WAVE", "AVATAR"]);
    assert.deepEqual(lines(disabled).map(line => line.map(g => g.text).join("")), ["AVATAR", "WAVE", "AVATAR"]);
    for (const [i, glyph] of actual[1]!.entries()) assert.ok(Math.abs(glyph.x - actual[0]![i]!.x) < 0.0001);
  });
  for (const font of ["Arial", "Calibri"])
  it(`leaves glyph advances without pairs unchanged: ${font} (${route})`, async () => {
    const enabled = await convert(table(run("HHH HHH", 1, "000000", font)), route);
    const disabled = await convert(table(run("HHH HHH", 0, "000000", font)), route);
    assert.equal(enabled.length, disabled.length);
    for (const [i, glyph] of enabled.entries()) {
      assert.equal(glyph.text, disabled[i]!.text);
      assert.equal(glyph.y, disabled[i]!.y);
      assert.ok(Math.abs(glyph.x - disabled[i]!.x) < 0.0001, `${i}: ${glyph.x}, disabled ${disabled[i]!.x}`);
    }
  });
}
