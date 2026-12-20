import {DocxCellLines} from "./docx-cell-lines.js";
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

// Recorded @matbee/libreoffice-converter 2.7.2 glyph origins; no runtime oracle.
for (const fixture of ["docx-cell-automatic-decimal", "docx-cell-leading-decimal"]) {
  const samples: {name: string; glyphs: [string, number, number, number, string][]}[] = JSON.parse(await readFile(new URL(`./fixtures/${fixture}/expected.json`, import.meta.url), "utf8"));
  for (const route of ["command", "sync", "file", "async"] as const) for (const sample of samples)
  if (route === "command" || route === "sync" || sample.name === "table-decimal-next-fraction-one" || sample.name === "leading-decimal-compose-next-w180-s72-leading" || sample.name === "leading-decimal-controls-w120-s72-interval18")
  it(`aligns automatic decimal cell tabs: ${sample.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}/${sample.name}.docx`, import.meta.url)));
    const glyphs = await convert(input, route);
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g[0]).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const [, x, y, size, font] = sample.glyphs[index]!;
      assert.ok(Math.abs(glyph.matrix[4] - x) < (fixture === "docx-cell-leading-decimal" ? 0.11 : 0.16), `glyph ${index} x: ${glyph.matrix[4]} vs ${x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - y) < (fixture === "docx-cell-leading-decimal" ? 0.11 : 0.16), `glyph ${index} y: ${792 - glyph.baselineY} vs ${y}`);
      assert.equal(glyph.fontSize, size);
      assert.equal(glyph.fontName.replaceAll("-", ""), font.replaceAll("-", ""));
    }
  });
}

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const tab = (position = 1440, value = "decimal") => `<w:tab w:val="${value}" w:pos="${position}"/>`;
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text.replaceAll("\t", "</w:t><w:tab/><w:t>").replaceAll("\n", "</w:t><w:br/><w:t>")}</w:t></w:r>`;
function document(paragraphs: string, styles = "", body = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Table"/><w:tblLook w:val="04A0"/><w:tblCellMar><w:left w:w="100"/><w:right w:w="100"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${paragraphs}</w:tc><w:tc><w:p><w:pPr><w:tabs>${tab(1440, "clear")}</w:tabs></w:pPr>${run("Neighbor")}</w:p></w:tc></w:tr></w:tbl>${body}<w:sectPr><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}>${styles}</w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "sync"] as const) {
  it(`requires exactly one decimal stop and keeps body paragraphs unchanged (${route})`, async () => {
    const cases = ["", tab(1440, "left"), tab(1440, "right"), tab(1440, "center"), tab(), tab(0, "left") + tab(), tab() + tab(2880)];
    const paragraphs = cases.map(stops => `<w:p><w:pPr><w:tabs>${stops}</w:tabs></w:pPr>${run("12.3")}</w:p>`).join("");
    const glyphs = await convert(document(paragraphs, "", paragraphs), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "12.3".repeat(cases.length) + "Neighbor" + "12.3".repeat(cases.length));
    for (let index = 0; index < cases.length; index++) {
      const field = glyphs.slice(index * 4, index * 4 + 4);
      assert.ok(Math.abs(field[index === 4 ? 2 : 0]!.matrix[4] - (index === 4 ? 167.1 : 95.1)) < 0.02);
      assert.equal(glyphs[cases.length * 4 + 8 + index * 4]!.matrix[4], 90.1);
    }
    assert.equal(glyphs[cases.length * 4]!.matrix[4], 345.1);
  });
  it(`resolves inherited, cleared and direct stops, mixed runs and hard breaks (${route})`, async () => {
    const styles = `<w:style w:type="table" w:styleId="Base"><w:pPr><w:tabs>${tab()}</w:tabs></w:pPr></w:style><w:style w:type="table" w:styleId="Table"><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Parent"><w:pPr><w:tabs>${tab(1440, "clear")}${tab(2160)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>`;
    const paragraphs = `<w:p>${run("EUR1")}${run("2", '<w:b/><w:sz w:val="32"/>')}${run(".3\n1234\n1")}${run(".23", "<w:i/>")}</w:p><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("12.3")}</w:p><w:p><w:pPr><w:pStyle w:val="Child"/><w:tabs>${tab(2160, "clear")}${tab(1800)}</w:tabs></w:pPr>${run("12.3")}</w:p><w:p><w:pPr><w:tabs>${tab(1440, "clear")}</w:tabs></w:pPr>${run("12.3")}</w:p>`;
    const glyphs = await convert(document(paragraphs, styles), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "EUR12.312341.2312.312.312.3Neighbor");
    // A formatting boundary completes its layout portion to the nearest twip.
    for (const [index, anchor] of [[5, 167.1], [12, 167.1], [17, 203.1], [21, 185.1]])
      assert.ok(Math.abs(glyphs[index!]!.matrix[4] - anchor!) <= 0.025 + 1e-6, `anchor ${index}: ${glyphs[index!]!.matrix[4]} vs ${anchor}`);
    const lastInteger = glyphs[10]!;
    assert.ok(Math.abs(lastInteger.matrix[4] + lastInteger.advanceWidth - 167.1) < 0.02);
    assert.equal(glyphs[23]!.matrix[4], 95.1, "clearing the sole stop restores the cell origin");
    assert.ok(glyphs[4]!.fontName.includes("Bold")); assert.equal(glyphs[4]!.fontSize, 16);
    assert.ok(glyphs[12]!.fontName.includes("Italic"));
    assert.ok(glyphs[12]!.baselineY < glyphs[5]!.baselineY);
    const control = await convert(document(paragraphs), route);
    assert.deepEqual(glyphs.slice(-8).map(g => [g.unicode, g.matrix]), control.slice(-8).map(g => [g.unicode, g.matrix]));
  });
}

it("automatic decimal cell alignment requires Word-compatible tabs and resets on wraps", () => {
  function layout(text: string, compatible: boolean, width = 100) {
    const lines = new DocxCellLines(width, undefined, undefined, 0, undefined, compatible ? 36 : undefined, [{position: 50, alignment: "decimal"}]);
    return [...Array.from(text).flatMap(character => [...lines.add(character, 1, 10)]), lines.finish()];
  }
  assert.equal(layout("12.3", false)[0]!.left, 0);
  assert.equal(layout("12.3", true)[0]!.left, 30);
  assert.deepEqual(layout("12.3\n1.23", true).map(line => line.left), [30, 40]);
  assert.deepEqual(layout("1234 1.2", true, 60).map(line => [line.start, line.end, line.left]), [[0, 4, 10], [5, 8, 30]]);
  assert.deepEqual(layout("AB 1.2345", true, 80).map(line => [line.start, line.end, line.left]), [[0, 2, 30], [3, 9, 20]]);
  assert.deepEqual(layout("12345678", true, 60).map(line => [line.start, line.end, line.left]), [[0, 6, 0], [6, 8, 30]]);
});

  for (const route of ["file", "command"] as const)
  for (const failure of ["none", "storage limit", "cancel publication", "output limit"] as const)
  it(`automatic decimal cell tabs preserve bounded storage and atomic output: ${failure} (${route})`, async () => {
    const unpadded = document(`<w:p><w:pPr><w:tabs>${tab()}</w:tabs></w:pPr>${run("\t12.3")}</w:p>`);
    const expected = failure === "none" ? await convert(unpadded, route) : undefined;
    const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(unpadded)), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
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
        assert.equal(glyphs.map(g => g.unicode).join(""), "12.3Neighbor");
        assert.deepEqual(glyphs, expected, "bounded storage keeps the unpadded document layout");
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally { await fs.destroy(); }
  });
