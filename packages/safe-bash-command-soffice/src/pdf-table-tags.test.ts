import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef } from "pdf-lib";
import { PdfDocument, dictGet, parseContentOperators, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
const table = (rows: string[][]) => `<w:tbl>${rows.map(row => `<w:tr>${row.map(text => `<w:tc>${paragraph(text)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
type Structure = {role: string; children?: Structure[]; text?: string; colSpan?: number};
const cell = (...texts: string[]): Structure => ({role: "TD", children: texts.map(text => ({role: "P", text}))});
const expectedTable = (rows: string[][]): Structure => ({role: "Table", children: rows.map(row => ({role: "TR", children: row.map(text => cell(text))}))});

async function inspect(bytes: Uint8Array): Promise<Structure[]> {
  const pdf = await PDFDocument.load(bytes), parsed = PdfDocument.load(bytes);
  const rootRef = pdf.catalog.get(PDFName.of("StructTreeRoot")), root = pdf.context.lookup(rootRef, PDFDict);
  const documentRef = root.lookup(PDFName.of("K"), PDFArray).get(0);
  const parents = root.lookup(PDFName.of("ParentTree"), PDFDict).lookup(PDFName.of("Nums"), PDFArray);
  const seen = new Set<string>();
  const visit = (ref: unknown, parent: unknown): Structure => {
    assert.ok(ref instanceof PDFRef);
    const element = pdf.context.lookup(ref, PDFDict), role = element.lookup(PDFName.of("S"), PDFName).decodeText();
    assert.equal(element.get(PDFName.of("P")), parent);
    const children = element.lookup(PDFName.of("K"));
    if (children instanceof PDFArray) {
      const result: Structure = {role, children: children.asArray().map(child => visit(child, ref))};
      const attributes = element.lookup(PDFName.of("A"));
      if (attributes instanceof PDFDict) {
        assert.equal(attributes.lookup(PDFName.of("O"), PDFName).decodeText(), "Table");
        result.colSpan = attributes.lookup(PDFName.of("ColSpan"), PDFNumber).asNumber();
      }
      return result;
    }
    assert.ok(children instanceof PDFNumber);
    const mcid = children.asNumber(), page = pdf.getPages().findIndex(page => page.ref === element.get(PDFName.of("Pg")));
    assert.ok(page >= 0, "marked content points to a retained output page");
    const key = pdf.getPage(page).node.lookup(PDFName.of("StructParents"), PDFNumber).asNumber();
    assert.equal(parents.lookup(page * 2, PDFNumber).asNumber(), key);
    assert.equal(parents.lookup(page * 2 + 1, PDFArray).get(mcid), ref);
    assert.equal(seen.has(`${page}:${mcid}`), false); seen.add(`${page}:${mcid}`);
    const chunks: Uint8Array[] = [];
    let active = false, matches = 0;
    for (const command of parseContentOperators(parsed.getPage(page).getRawContentStream())) {
      if (command.operator === "BDC") {
        const properties = command.operands[1], id = properties?.kind === "dict" ? dictGet(properties, "MCID") : undefined;
        active = id?.kind === "number" && id.value === mcid;
        if (active) { matches++; const tag = command.operands[0]; assert.ok(tag?.kind === "name"); assert.equal(tag.decoded, role); }
      } else if (command.operator === "EMC") active = false;
      else if (active) {
        assert.ok(!["S", "s", "f", "f*", "B", "B*"].includes(command.operator), "borders and fills are not meaningful cell text");
        for (const operand of command.operands) chunks.push(serializeCosNodeBytes(operand), Buffer.from(" "));
        chunks.push(Buffer.from(command.operator + "\n"));
      }
    }
    assert.equal(matches, 1);
    const textPage = parsed.getPage(page), original = textPage.getRawContentStream();
    textPage.setRawContentStream(Buffer.concat(chunks));
    const text = textPage.extractText().trim();
    textPage.setRawContentStream(original);
    return {role, text};
  };
  const result = visit(documentRef, rootRef);
  assert.equal(result.role, "Document");
  let count = 0;
  for (let page = 0; page < pdf.getPageCount(); page++) count += parents.lookup(page * 2 + 1, PDFArray).size();
  assert.equal(seen.size, count, "every ParentTree entry belongs to a marked paragraph");
  return result.children!;
}

for (const route of ["sync", "async", "command"] as const) {
  async function convert(input: Uint8Array, filter: Record<string, unknown>) {
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(filter)}`, "/input.docx"];
    let stderr = "";
    try {
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
      return route === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!;
    } finally { await fs.destroy(); }
  }
  it(`retains the reported table hierarchy and cell text (${route})`, async () => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-tags-table.docx", import.meta.url)));
    const output = await convert(input, {UseTaggedPDF: true});
    assert.deepEqual(await inspect(output), [{role: "P", text: "Table introduction"}, expectedTable([["Name", "Value"], ["Alpha", "42"]])]);
  });
  it(`retains merged cell spans and paragraph children (${route})`, async () => {
    const input = document('<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>'
      + paragraph("Merged", '<w:pStyle w:val="Normal"/>') + paragraph("Second paragraph") + '</w:tc></w:tr>'
      + '<w:tr><w:tc>' + paragraph("Left") + '</w:tc><w:tc>' + paragraph("Right") + '</w:tc></w:tr></w:tbl>');
    const tagged = await convert(input, {UseTaggedPDF: true}), plain = await convert(input, {UseTaggedPDF: false});
    assert.deepEqual(await inspect(tagged), [{role: "Table", children: [
      {role: "TR", children: [{...cell("Merged", "Second paragraph"), colSpan: 2}]},
      {role: "TR", children: [cell("Left"), cell("Right")]}
    ]}]);
    assert.equal((await PDFDocument.load(plain)).catalog.has(PDFName.of("StructTreeRoot")), false);
    assert.deepEqual(PdfDocument.load(tagged).getPage(0).renderToPng(), PdfDocument.load(plain).getPage(0).renderToPng());
  });
  it(`keeps consecutive tables and empty cells distinct (${route})`, async () => {
    const rows = [["Only"]], empty = [["", "Next"]];
    assert.deepEqual(await inspect(await convert(document(table(rows) + table(rows) + table(empty)), {UseTaggedPDF: true})),
      [expectedTable(rows), expectedTable(rows), expectedTable(empty)]);
  });
  it(`keeps wrapped cell lines in one paragraph (${route})`, async () => {
    const text = "Wrapped cell paragraph ".repeat(12).trim();
    const input = document('<w:tbl><w:tr><w:tc>' + paragraph(text, '<w:jc w:val="center"/>') + '</w:tc><w:tc>' + paragraph("Next") + '</w:tc></w:tr></w:tbl>');
    const entries = await inspect(await convert(input, {UseTaggedPDF: true}));
    const paragraphs = entries[0]!.children![0]!.children![0]!.children!;
    assert.equal(paragraphs.length, 1);
    assert.equal(paragraphs[0]!.text!.split(/\s+/).join(" "), text);
  });
  it(`keeps paginated rows in reading order (${route})`, async () => {
    const rows = Array.from({length: 6}, (_, index) => [`Row ${index}`, `Value ${index}`]);
    const input = document(table(rows) + '<w:sectPr><w:pgSz w:w="12240" w:h="4000"/></w:sectPr>');
    const output = await convert(input, {UseTaggedPDF: true});
    assert.ok(PdfDocument.load(output).pageCount > 1);
    const entries = await inspect(output);
    assert.deepEqual(entries.flatMap(entry => entry.children!), expectedTable(rows).children);
    const selected = await inspect(await convert(input, {UseTaggedPDF: true, PageRange: "2"}));
    assert.deepEqual(selected, [entries[1]]);
  });
  for (const [range, order] of [["2", [1]], ["2,1,2", [1, 0, 1]]] as const)
    it(`keeps table ParentTree links on PageRange ${range} (${route})`, async () => {
      const input = document(paragraph("First", '<w:pStyle w:val="Heading1"/>') + table([["One", "Two"]])
        + paragraph("Second", '<w:pStyle w:val="Heading2"/><w:pageBreakBefore/>') + table([["Three", "Four"]]));
      const output = await convert(input, {UseTaggedPDF: true, PageRange: range});
      const entries: Structure[][] = [[{role: "H1", text: "First"}, expectedTable([["One", "Two"]])],
        [{role: "H2", text: "Second"}, expectedTable([["Three", "Four"]])]];
      assert.deepEqual(await inspect(output), order.flatMap(index => entries[index]!));
    });
}
