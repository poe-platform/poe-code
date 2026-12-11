import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
function document(kind = "header", crowded = false, cellText = "Company", secondWidth = 2000) {
  const entries: Record<string, string> = {};
  const table = `<w:tbl><w:tblPr><w:tblW w:w="${2000 + secondWidth}" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="${secondWidth}"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph(cellText)}</w:tc><w:tc><w:tcPr><w:tcW w:w="${secondWidth}" w:type="dxa"/></w:tcPr>${paragraph("Quarterly report")}</w:tc></w:tr></w:tbl>`;
  for (const story of ["header", "footer"]) {
    const tag = story === "header" ? "hdr" : "ftr";
    entries[`word/${story}.xml`] = `<w:${tag} xmlns:w="${w}">${paragraph(`DEFAULT ${story}`)}${story === kind ? table + paragraph("Story end") : ""}</w:${tag}>`;
  }
  const body = crowded ? Array.from({length: 55}, (_, index) => paragraph(`Body row ${index}`)).join("") : ["First", "Second", "Third"].map(label => `<w:p>${label === "First" ? "" : '<w:pPr><w:pageBreakBefore/></w:pPr>'}<w:r><w:t>${label} page</w:t></w:r></w:p>`).join("");
  entries["word/document.xml"] = `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/><w:pgMar w:top="${crowded ? 0 : 1440}" w:bottom="${crowded ? 0 : 1440}" w:left="1800" w:right="1440" w:header="480" w:footer="600"/><w:titlePg w:val="false"/></w:sectPr></w:body></w:document>`;
  entries["word/_rels/document.xml.rels"] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["header", "footer"].map(story => `<Relationship Id="${story}" Type="${r}/${story}" Target="${story}.xml"/>`).join("")}</Relationships>`;
  entries["word/settings.xml"] = `<w:settings xmlns:w="${w}"><w:evenAndOddHeaders w:val="false"/></w:settings>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

const modes = ["sync", "async", "retained", "soffice", "libreoffice"] as const;
async function convert(mode: typeof modes[number], input: Uint8Array, previous?: Uint8Array) {
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  if (previous) { files.set("/doc.pdf", previous); await writeFuseFile(fs, "/doc.pdf", previous); }
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let diagnostic = "";
  const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } };
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "retained" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  if ("stderr" in result) diagnostic = result.stderr as string;
  const buffered = mode === "sync" || mode === "async";
  assert.deepEqual(buffered ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered && !previous ? ["doc.docx"] : ["doc.docx", "doc.pdf"]);
  return { result, diagnostic, output: buffered ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf") };
}

for (const mode of modes) {
  for (const [name, before, after] of [
    ["merged cells", '<w:tcW w:w="2000" w:type="dxa"/>', '<w:gridSpan w:val="2"/>'],
    ["nested table", paragraph("Company"), `<w:tbl><w:tr><w:tc>${paragraph("Nested")}</w:tc></w:tr></w:tbl>`],
    ["zero grid width", '<w:gridCol w:w="2000"/>', '<w:gridCol w:w="0"/>'],
    ["oversize grid", '<w:gridCol w:w="2000"/>', '<w:gridCol w:w="20000"/>'],
    ["mismatched cell width", '<w:tcW w:w="2000" w:type="dxa"/>', '<w:tcW w:w="4000" w:type="dxa"/>'],
    ["missing cell", `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph("Company")}</w:tc>`, ""],
    ["height overflow", paragraph("Company"), paragraph("Tall cell").repeat(60)]
  ]) it(`rejects DOCX story table ${name} atomically (${mode})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(document()));
    entries["word/header.xml"] = new TextEncoder().encode(new TextDecoder().decode(entries["word/header.xml"]).replace(before!, after!));
    const previous = Uint8Array.of(1, 2, 3);
    const {result, diagnostic, output} = await convert(mode, createStoredZipArchive(entries), previous);
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("header"), diagnostic);
    assert.deepEqual(output, previous);
  });
  for (const kind of ["header", "footer"]) it(`repeats two-cell DOCX ${kind} tables on three pages (${mode})`, async () => {
    const {result, diagnostic, output} = await convert(mode, document(kind));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 3);
    for (let index = 0; index < 3; index++) {
      const page = pdf.getPage(index), text = page.extractText();
      for (const label of ["DEFAULT header", "DEFAULT footer", "Quarterly report", "Story end", ["First page", "Second page", "Third page"][index]!]) assert.ok(text.includes(label), text);
      const glyphs = page.evaluateDisplayList().glyphs;
      const right = glyphs.find(glyph => glyph.unicode === "Q")!;
      const left = glyphs.find(glyph => glyph.unicode === "C" && glyph.baselineY === right.baselineY)!;
      assert.equal(right.matrix[4] - left.matrix[4], 100, "cell origins follow the explicit 2000-twip first column");
      assert.equal(glyphs.filter(glyph => glyph.baselineY === right.baselineY).map(glyph => glyph.unicode).join(""), "CompanyQuarterly report");
      const body = glyphs.find(glyph => glyph.unicode === "p" && glyph.baselineY !== right.baselineY)!;
      assert.ok(kind === "header" ? right.baselineY > body.baselineY + 15 : right.baselineY < body.baselineY - 15);
    }
  });
  for (const kind of ["header", "footer"]) it(`reserves wrapped DOCX ${kind} table height during automatic pagination (${mode})`, async () => {
    const {result, diagnostic, output} = await convert(mode, document(kind, true, "Company words ".repeat(12), 3000));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.ok(pdf.pageCount > 1);
    let rows = 0;
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      const body = glyphs.filter(glyph => glyph.unicode === "B"), end = glyphs.find(glyph => glyph.unicode === "S")!;
      const right = glyphs.find(glyph => glyph.unicode === "Q")!;
      assert.ok(body.length > 0);
      rows += body.length;
      assert.equal(right.matrix[4], 190);
      assert.ok(kind === "header" ? Math.max(...body.map(glyph => glyph.baselineY)) < end.baselineY - 15 : Math.min(...body.map(glyph => glyph.baselineY)) > right.baselineY + 15);
      assert.ok(end.baselineY < right.baselineY - 30, "the following paragraph stays below the tallest cell");
      for (const glyph of glyphs) assert.ok(glyph.bbox[0] >= 90 && glyph.bbox[2] <= 540 && glyph.bbox[1] >= 0 && glyph.bbox[3] <= 792);
    }
    assert.equal(rows, 55, "every body paragraph occurs exactly once");
  });
}

for (const mode of ["write", "finish", "publish", "cancel", "budget"] as const) it(`preserves table story input/output and cleans retained storage on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
      if (mode === "publish") throw failure;
      const source = (async function* () {
        for await (const bytes of chunks) {
          if (mode === "write") throw failure;
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
        if (mode === "finish") throw failure;
      })();
      return target.publish!(parent, name, source, options);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});
