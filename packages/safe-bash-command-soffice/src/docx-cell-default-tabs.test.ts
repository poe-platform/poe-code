import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

function document(text: string, interval = 720, width = 4000) {
  const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblCellMar><w:left w:w="100"/><w:right w:w="100"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p>${run(text)}</w:p></w:tc><w:tc><w:p>${run("Neighbor")}</w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/settings.xml": `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="${interval}"/></w:settings>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}
const tab = '</w:t><w:tab/><w:t xml:space="preserve">';
for (const route of ["command", "file", "async", "sync"] as const) {
  for (const interval of [360, 720, 1440]) it(`lays out cell tabs on the ${interval}twip grid (${route})`, async () => {
    const glyphs = await convert(document(`A${tab}12.3`, interval), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "A12.3Neighbor");
    assert.equal(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4], interval / 20);
    assert.equal(glyphs[1]!.baselineY, glyphs[0]!.baselineY);
    assert.equal(glyphs[1]!.fontSize, 12);
  });
  it(`preserves leading, repeated, hard-break and split-run tabs (${route})`, async t => {
    const control = await convert(document("A"), route);
    for (const text of [`${tab}${tab}A`, `B${tab}${tab}A`, `B</w:t><w:br/><w:t>${tab}${tab}A`, `B</w:t></w:r><w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:tab/><w:tab/><w:t>A`])
    await t.test(`preserves leading, repeated, hard-break and split-run tabs (${route}, ${text})`, async () => {
      const glyphs = await convert(document(text), route);
      const a = glyphs.find(g => g.unicode === "A")!;
      assert.equal(a.matrix[4] - control[0]!.matrix[4], 72);
      assert.ok(!glyphs.some(g => g.unicode === "?" || g.unicode === "\t"));
      assert.deepEqual(glyphs.slice(-8).map(g => [g.unicode, g.matrix, g.fontSize, g.fontName]), control.slice(-8).map(g => [g.unicode, g.matrix, g.fontSize, g.fontName]));
    });
  });
  it(`wraps after a leading tab that fills the cell (${route})`, async () => {
    const glyphs = await convert(document(`${tab}After`, 720, 800), route);
    const control = await convert(document("After", 720, 800), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "AfterNeighbor");
    assert.equal(glyphs[0]!.matrix[4], control[0]!.matrix[4]);
    assert.ok(glyphs[0]!.baselineY < control[0]!.baselineY);
    assert.ok(glyphs.slice(0, 5).every(g => g.baselineY === glyphs[0]!.baselineY));
  });
  it(`wraps the word after a cell tab (${route})`, async () => {
    const glyphs = await convert(document(`A${tab}After`, 720, 1200), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "AAfterNeighbor");
    assert.equal(glyphs[1]!.matrix[4], glyphs[0]!.matrix[4]);
    assert.ok(glyphs[1]!.baselineY < glyphs[0]!.baselineY);
  });
}
for (const route of ["file", "command"] as const)
for (const failure of ["none", "storage limit", "cancel publication", "output limit"] as const)
it(`cell default tabs preserve bounded storage and atomic output: ${failure} (${route})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(document(`A${tab}12.3`, 1440))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384, "bounded backing writes");
        if (++writes === 8 && failure === "storage limit") throw stopped;
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        largest = Math.max(largest, bytes.length);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0 && writes > 0); assert.equal(closed, created);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    else {
      const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), "A12.3Neighbor");
      assert.equal(glyphs[1]!.matrix[4], 167.1);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2).
const samples: {name: string; glyphs: [string, number, number, number, string][]}[] = JSON.parse(await readFile(new URL("./fixtures/docx-cell-default-tabs/expected.json", import.meta.url), "utf8"));
for (const route of ["command", "sync"] as const) for (const sample of samples)
it(`matches the recorded table-tab glyphs: ${sample.name} (${route})`, async () => {
  // The recorded PDF extraction omits ordinary-space glyphs.
  const glyphs = (await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-cell-default-tabs/${sample.name}.docx`, import.meta.url))), route)).filter(g => g.unicode !== " ");
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g[0]).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const [, x, y, size, font] = sample.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.16, `glyph ${index} x: ${glyph.matrix[4]} vs ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - y) < 0.16, `glyph ${index} y`);
    assert.equal(glyph.fontSize, size);
    assert.equal(glyph.fontName.replaceAll("-", ""), font.replaceAll("-", ""));
  }
});
