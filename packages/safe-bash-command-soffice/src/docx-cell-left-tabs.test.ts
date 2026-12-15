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

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2).
const samples: {name: string; glyphs: [string, number, number, number, string][]}[] = JSON.parse(await readFile(new URL("./fixtures/docx-cell-left-tabs/expected.json", import.meta.url), "utf8"));
for (const route of ["command", "file", "async", "sync"] as const) for (const sample of samples)
if (route === "command" || route === "sync" || sample.name === "table-tabs-next-left-direct")
it(`matches the recorded left cell-tab glyphs: ${sample.name} (${route})`, async () => {
  // The recorded PDF extraction omits ordinary-space glyphs.
  const glyphs = (await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-cell-left-tabs/${sample.name}.docx`, import.meta.url))), route)).filter(g => g.unicode !== " ");
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g[0]).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const [, x, y, size, font] = sample.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.16, `glyph ${index} x: ${glyph.matrix[4]} vs ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - y) < 0.16, `glyph ${index} y`);
    assert.equal(glyph.fontSize, size);
    assert.equal(glyph.fontName.replaceAll("-", ""), font.replaceAll("-", ""));
  }
});

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const tab = (position: number, alignment = "left") => `<w:tab w:val="${alignment}" w:pos="${position}"/>`;
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text.replaceAll("\t", "</w:t><w:tab/><w:t>").replaceAll("\n", "</w:t><w:br/><w:t>")}</w:t></w:r>`;
function document(paragraphs: string, styles = "", width = 5000) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Table"/><w:tblLook w:val="04A0"/><w:tblCellMar><w:left w:w="100"/><w:right w:w="100"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${paragraphs}</w:tc><w:tc><w:p>${run("Neighbor")}</w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}>${styles}</w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "sync"] as const) {
  it(`merges and clears table and paragraph stops, retaining formatted spans and paragraph resets (${route})`, async () => {
    const styles = `<w:style w:type="table" w:styleId="Base"><w:pPr><w:tabs>${tab(1440)}${tab(2880)}</w:tabs></w:pPr></w:style><w:style w:type="table" w:styleId="Table"><w:basedOn w:val="Base"/><w:tblStylePr w:type="firstCol"><w:pPr><w:tabs>${tab(1440, "clear")}${tab(2160)}</w:tabs></w:pPr></w:tblStylePr></w:style><w:style w:type="paragraph" w:styleId="Parent"><w:pPr><w:tabs>${tab(2160, "clear")}${tab(3600)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>`;
    const input = document(`<w:p><w:pPr><w:pStyle w:val="Child"/><w:tabs>${tab(2880, "clear")}${tab(1800)}</w:tabs></w:pPr>${run("A\tB")}${run("C", "<w:b/>")}${run("\tD\nE\tF")}</w:p><w:p>${run("G\tH")}</w:p>`, styles);
    const glyphs = await convert(input, route), origin = glyphs[0]!.matrix[4];
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHNeighbor");
    for (const [letter, offset] of [["B", 90], ["D", 180], ["E", 0], ["F", 90], ["G", 0], ["H", 108]] as const)
      assert.ok(Math.abs(glyphs.find(g => g.unicode === letter)!.matrix[4] - origin - offset) < 0.0001, letter);
    assert.ok(glyphs[2]!.fontName.includes("Bold"));
    assert.equal(glyphs[2]!.baselineY, glyphs[1]!.baselineY);
    assert.ok(glyphs[4]!.baselineY < glyphs[0]!.baselineY);
  });
  it(`wraps the complete split-run word after a left stop (${route})`, async () => {
    const glyphs = await convert(document(`<w:p><w:pPr><w:tabs>${tab(1440)}</w:tabs></w:pPr>${run("A\tAf")}${run("ter", "<w:b/>")}</w:p>`, "", 1900), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "AAfterNeighbor");
    assert.equal(glyphs[1]!.matrix[4], glyphs[0]!.matrix[4]);
    assert.ok(glyphs[1]!.baselineY < glyphs[0]!.baselineY);
    assert.ok(glyphs.slice(1, 6).every(g => g.baselineY === glyphs[1]!.baselineY));
  });
}
for (const route of ["file", "command"] as const)
for (const failure of ["none", "storage limit", "cancel publication", "output limit"] as const)
it(`cell left tabs preserve bounded storage and atomic output: ${failure} (${route})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(document(`<w:p><w:pPr><w:tabs>${tab(1440)}</w:tabs></w:pPr>${run("A\t12.3")}</w:p>`))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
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
