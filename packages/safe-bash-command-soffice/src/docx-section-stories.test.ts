import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { toByteSource } from "safe-bash-contracts/io";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeCli } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
function document(sections: {header?: string | undefined; footer?: string | undefined; first?: string; even?: string; title?: boolean; lines?: number; pages?: number; height?: number}[]) {
  const entries: Record<string, string> = {};
  let relationships = "", body = "";
  for (const [index, section] of sections.entries()) {
    let references = "";
    for (const key of ["header", "footer", "first", "even"] as const) {
      if (section[key] === undefined) continue;
      const kind = key === "footer" ? "footer" : "header", id = `${key}${index}`;
      references += `<w:${kind}Reference w:type="${key === "first" || key === "even" ? key : "default"}" r:id="${id}"/>`;
      relationships += `<Relationship Id="${id}" Type="${r}/${kind}" Target="${id}.xml"/>`;
      const tag = kind === "header" ? "hdr" : "ftr";
      entries[`word/${id}.xml`] = `<w:${tag} xmlns:w="${w}">${section[key] ? paragraph(section[key]) : ""}</w:${tag}>`;
    }
    for (let page = 0; page < (section.pages ?? 1); page++)
      body += Array.from({length: section.lines ?? 1}, (_, line) => paragraph(`Body ${index + 1}.${line + 1}`, page && !line ? "<w:pageBreakBefore/>" : "")).join("");
    const properties = `<w:sectPr>${references}<w:type w:val="nextPage"/>${section.height ? `<w:pgSz w:w="12240" w:h="${section.height * 20}"/>` : ""}${section.title ? "<w:titlePg/>" : ""}</w:sectPr>`;
    body += index === sections.length - 1 ? properties : paragraph("", properties);
  }
  entries["[Content_Types].xml"] = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  entries["word/document.xml"] = `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}</w:body></w:document>`;
  entries["word/_rels/document.xml.rels"] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`;
  if (sections.some(section => section.even !== undefined)) entries["word/settings.xml"] = `<w:settings xmlns:w="${w}"><w:evenAndOddHeaders/></w:settings>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}

for (const mode of ["sync", "async", "command"] as const) {
  async function convert(input: Uint8Array) {
    const original = Uint8Array.from(input), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    try {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
      assert.equal(Buffer.compare(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx")!, original), 0);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
      return PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    } finally { await fs.destroy(); }
  }
  it(`renders the supplied two-section headers (${mode})`, async () => {
    const pdf = await convert(readFileSync(new URL("./fixtures/section-headers.docx", import.meta.url)));
    assert.equal(pdf.pageCount, 2);
    for (const [index, label] of ["FIRST", "SECOND"].entries()) {
      const text = pdf.getPage(index).extractText();
      assert.ok(text.includes(`${label} HEADER`), text);
      assert.ok(text.includes(index ? "Second section" : "First section"), text);
      assert.ok(!text.includes(`${index ? "FIRST" : "SECOND"} HEADER`), text);
    }
  });
  it(`inherits omitted stories and allows explicit blank headers (${mode})`, async () => {
    const headers = [undefined, "ALPHA", undefined, "BETA", "", undefined];
    const pdf = await convert(document(headers.map((header, index) => ({header, footer: index === 1 ? "FOOTER" : undefined}))));
    assert.equal(pdf.pageCount, headers.length);
    for (const [index, header] of ["", "ALPHA", "ALPHA", "BETA", "", ""].entries()) {
      const text = pdf.getPage(index).extractText();
      assert.ok(text.includes(`Body ${index + 1}.1`));
      for (const label of ["ALPHA", "BETA"]) assert.equal(text.includes(label), label === header, text);
      assert.equal(text.includes("FOOTER"), index > 0, text);
    }
  });
  it(`resets first-page selection per section and inherits disabled first references (${mode})`, async () => {
    const pdf = await convert(document([{header: "DEFAULT", first: "TITLE", even: "EVEN"}, {title: true}, {header: "LAST"}, {title: true, first: "NEW TITLE"}]));
    assert.equal(pdf.pageCount, 4);
    for (const [index, expected] of ["DEFAULT", "TITLE", "LAST", "NEW TITLE"].entries()) {
      const lines = pdf.getPage(index).extractText().split("\n");
      for (const label of ["DEFAULT", "TITLE", "EVEN", "LAST", "NEW TITLE"]) assert.equal(lines.includes(label), label === expected, lines.join("\n"));
    }
  });
  it(`inherits even headers across section boundaries (${mode})`, async () => {
    const pdf = await convert(document([{header: "DEFAULT", even: "EVEN", pages: 2}, {header: "LATER", first: "FIRST", title: true, pages: 3}]));
    assert.equal(pdf.pageCount, 5);
    for (const [index, expected] of ["DEFAULT", "EVEN", "FIRST", "EVEN", "LATER"].entries()) {
      const lines = pdf.getPage(index).extractText().split("\n");
      for (const label of ["DEFAULT", "EVEN", "FIRST", "LATER"]) assert.equal(lines.includes(label), label === expected, lines.join("\n"));
    }
  });
  it(`reserves the incoming section's taller header (${mode})`, async () => {
    const pdf = await convert(document([{header: "SHORT", height: 360}, {header: "TALL\n".repeat(8), lines: 12, height: 360}]));
    assert.ok(pdf.pageCount >= 3);
    for (let index = 1; index < pdf.pageCount; index++) {
      const lines = pdf.getPage(index).extractText().split("\n");
      assert.equal(lines.filter(line => line === "TALL").length, 8);
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      const header = glyphs.filter(glyph => glyph.unicode === "T"), body = glyphs.filter(glyph => glyph.unicode === "B");
      assert.ok(Math.min(...header.map(glyph => glyph.bbox[1])) > Math.max(...body.map(glyph => glyph.bbox[3])), "header and body ink do not overlap");
    }
  });
  it(`keeps each section's header during automatic pagination (${mode})`, async () => {
    const pdf = await convert(document([{header: "ALPHA", lines: 20, height: 360}, {header: "BETA", lines: 20, height: 360}]));
    assert.ok(pdf.pageCount >= 4);
    for (let index = 0; index < pdf.pageCount; index++) {
      const text = pdf.getPage(index).extractText();
      assert.equal(text.includes("ALPHA"), text.includes("Body 1."), text);
      assert.equal(text.includes("BETA"), text.includes("Body 2."), text);
    }
  });
}

for (const failure of ["missing later header", "overflowing later header", "output limit", "cancellation"] as const) it(`preserves files on section story ${failure}`, async () => {
  let input = document([{header: "FIRST"}, {header: failure === "overflowing later header" ? "LARGE\n".repeat(100) : "SECOND"}]);
  if (failure === "missing later header") {
    const entries = Object.fromEntries(readZipArchiveEntries(input));
    delete entries["word/header1.xml"];
    input = createStoredZipArchive(entries);
  }
  const previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  let diagnostic = "";
  try {
    const execute = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}
    });
    if (failure === "cancellation" || failure === "output limit")
      await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(diagnostic.includes("header"), diagnostic);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
