import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/docx-note-missing-placeholder/lines.json" with {type: "json"};

async function convert(input: Uint8Array, mode: "command" | "sync", failure?: string) {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"], controller = new AbortController();
  let stderr = "";
  if (failure === "cancellation") controller.abort();
  const execute = async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (failure === "output limit" || failure === "cancellation") {
    await assert.rejects(execute, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  } else {
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await execute();
    assert.equal(result.exitCode, failure ? 1 : 0, "stderr" in result ? result.stderr : stderr);
    if (failure) assert.ok(("stderr" in result ? result.stderr : stderr).includes(failure), "stderr" in result ? result.stderr : stderr);
  }
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  const output = mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  if (failure) { assert.deepEqual(output, previous); return; }
  const pdf = PdfDocument.load(output);
  return Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs);
}

for (const kind of ["footnote", "endnote"] as const) for (const mode of ["command", "sync"] as const) {
  test(`DOCX ${kind} generates an omitted internal label with recorded WASM geometry (${mode})`, async () => {
    const results = [];
    for (const suffix of ["marked", "same"]) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-missing-placeholder/note-family-${kind}-arial-${suffix}.docx`, import.meta.url)));
      const pages = (await convert(input, mode))!;
      assert.equal(pages.length, 1);
      const glyphs = pages[0]!, text = glyphs.map(g => g.unicode).join("");
      const marker = kind === "footnote" ? "1" : "i";
      assert.equal(text, `Before ${marker}after.Second body paragraph.${marker}FIRSTSECONDTHIRDSecond paragraph`);
      const note = glyphs.slice(text.indexOf(`${marker}FIRST`));
      const lines = new Map<number, typeof glyphs>();
      for (const g of note) lines.set(g.baselineY, [...lines.get(g.baselineY) ?? [], g]);
      const actual = [...lines.values()];
      assert.deepEqual(actual.map(line => line.map(g => g.unicode).join("")), reference[kind].map(line => line.text));
      // Recorded @matbee/libreoffice-converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0.
      for (const [index, line] of actual.entries()) {
        const expected = reference[kind][index]!;
        assert.ok(Math.abs(line[0]!.matrix[4] - expected.x) <= 0.11);
        assert.ok(Math.abs(792 - line[0]!.baselineY - expected.y) <= 0.11, JSON.stringify({actual: 792 - line[0]!.baselineY, expected}));
        assert.ok(line.every(g => g.fontSize === expected.size));
      }
      results.push(pages);
    }
    assert.deepEqual(results[1], results[0]);
  });
}

const encode = (text: string) => new TextEncoder().encode(text);
function fixture(kind: "footnote" | "endnote", content: string, relationship = true, id = "1", custom = false) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"${custom ? ' w:customMarkFollows="1"' : ""}/></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Note"><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:b/></w:rPr></w:style></w:styles>'),
    "word/_rels/document.xml.rels": encode(`<Relationships>${relationship ? `<Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/>` : ""}</Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:id="${id}">${content}</w:${kind}></w:${kind}s>`)
  });
}
for (const kind of ["footnote", "endnote"] as const) for (const mode of ["command", "sync"] as const) {
  for (const [content, relationship, id, custom, error] of [
    [`<w:p><w:r><w:${kind}Ref/><w:t>Text</w:t><w:${kind}Ref/></w:r></w:p>`, true, "1", false, `Invalid DOCX ${kind} marker`],
    ['<w:p><w:r><w:t>Text</w:t></w:r></w:p>', false, "1", false, `DOCX ${kind}s`],
    ['<w:p><w:r><w:t>Text</w:t></w:r></w:p>', true, "2", false, `Missing referenced DOCX ${kind}`],
    ['<w:p><w:r><w:t>Text</w:t></w:r></w:p>', true, "1", true, `Unsupported DOCX ${kind} reference`],
    ['<w:p><w:r><w:drawing/></w:r></w:p>', true, "1", false, `Unsupported DOCX ${kind} content`],
    ["", true, "1", false, `Invalid DOCX ${kind} marker`]
  ] as const) test(`DOCX ${kind} still rejects ${error} atomically (${mode})`, async () => {
    await convert(fixture(kind, content, relationship, id, custom), mode, error);
  });
}
for (const kind of ["footnote", "endnote"] as const) for (const failure of ["output limit", "cancellation"]) {
  test(`DOCX ${kind} without internal label preserves source and output on ${failure}`, async () => {
    await convert(fixture(kind, '<w:p><w:r><w:t>Text</w:t></w:r></w:p>'), "command", failure);
  });
}

for (const kind of ["footnote", "endnote"] as const) for (const mode of ["command", "sync"] as const) {
  for (const paragraph of ['<w:pStyle w:val="Note"/>', ...(kind === "endnote" ? ['<w:pageBreakBefore/>'] : [])]) {
    test(`DOCX ${kind} generates the first-paragraph label with inherited formatting (${paragraph}, ${mode})`, async () => {
      const content = '<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="40"/></w:rPr><w:t>First paragraph</w:t></w:r>';
      const omitted = (await convert(fixture(kind, `<w:p><w:pPr>${paragraph}</w:pPr>${content}</w:p>`), mode))!;
      const explicit = (await convert(fixture(kind, `<w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${content}</w:p>`), mode))!;
      assert.deepEqual(omitted, explicit);
      const marker = kind === "footnote" ? "1" : "i";
      assert.equal(omitted.flat().map(g => g.unicode).join(""), `Body${marker}${marker}First paragraph`);
      const glyphs = omitted.at(-1)!, label = glyphs[glyphs.length - "First paragraph".length - 1]!;
      assert.equal(label.fontSize, paragraph.includes("pStyle") ? 12 : 11);
      assert.equal(glyphs.at(-1)!.fontSize, 20);
    });
  }
}
