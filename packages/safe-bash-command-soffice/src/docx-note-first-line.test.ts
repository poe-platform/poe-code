import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/docx-note-first-line/lines.json" with {type: "json"};

async function convert(input: Uint8Array, mode: "command" | "sync", failure?: "output limit" | "cancellation" | "invalid indent") {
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
  }
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  if (failure) {
    assert.deepEqual(mode === "sync" ? files.get("/input.pdf") : await readFuseFile(fs, "/input.pdf"), previous);
    return;
  }
  return PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
}

function noteLines(pdf: PdfDocument) {
  const glyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
  const text = glyphs.map(glyph => glyph.unicode).join("");
  const start = text.lastIndexOf("Before") - 1;
  assert.ok(start >= 0);
  const lines = new Map<number, typeof glyphs>();
  for (const glyph of glyphs.slice(start)) lines.set(glyph.baselineY, [...lines.get(glyph.baselineY) ?? [], glyph]);
  return [...lines.values()].map(line => ({x: line[0]!.matrix[4], text: line.map(glyph => glyph.unicode).join("").trimEnd()}));
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM (LibreOfficeDev 24.8.8.0.0).
// Compare horizontal geometry and wrapping only; vertical spacing is independently owned.
for (const mode of ["command", "sync"] as const) for (const [name, expected] of Object.entries(reference))
it(`preserves recorded note first-line positions and wrapping: ${name} (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-first-line/${name}.docx`, import.meta.url)));
  const pdf = (await convert(input, mode))!;
  assert.equal(pdf.pageCount, 1);
  const actual = noteLines(pdf);
  assert.deepEqual(actual.map(line => line.text), expected.map(line => line.text.trimEnd()));
  for (const [index, line] of actual.entries()) assert.ok(Math.abs(line.x - expected[index]!.x) <= 0.11, JSON.stringify(actual));
  const body = pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode === "B").at(-1)!;
  assert.ok(Math.abs(body.matrix[4] - expected[0]!.bodyX!) <= 0.11);
});

function fixture(kind: "footnote" | "endnote", paragraph: string, inherited = "360", text = "Before note text ".repeat(12), second = "") {
  const encode = (value: string) => new TextEncoder().encode(value), w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:pPr><w:ind w:firstLine="${inherited}"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Note"><w:name w:val="Note"/><w:basedOn w:val="Base"/></w:style></w:styles>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/><w:t>${text}</w:t></w:r></w:p><w:p><w:pPr>${second}</w:pPr><w:r><w:t>Second paragraph</w:t></w:r></w:p></w:${kind}></w:${kind}s>`)
  });
}
for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const) {
  it(`${kind} scopes inherited first-line indentation and explicit zero resets (${mode})`, async () => {
    const results = [];
    for (const [properties, x] of [["", 90.1], ['<w:ind w:firstLine="360"/>', 108.1], ['<w:pStyle w:val="Note"/>', 108.1], ['<w:pStyle w:val="Note"/><w:ind w:firstLine="0"/>', 90.1]] as const) {
      const pdf = (await convert(fixture(kind, properties, "360", "Before " + "note text ".repeat(30)), mode))!;
      const lines = noteLines(pdf);
      assert.ok(lines.length >= 4);
      assert.equal(lines[0]!.x, x);
      assert.ok(lines.slice(1).every(line => line.x === 90.1));
      assert.equal(lines.at(-1)!.text, "Second paragraph");
      results.push(lines);
    }
    assert.deepEqual(results[0], results[3]);
    assert.deepEqual(results[1], results[2]);
    assert.notEqual(results[0]![0]!.text, results[1]![0]!.text);
  });
  it(`${kind} applies each paragraph's own first-line indent and leaves authored breaks at the continuation origin (${mode})`, async () => {
    const pdf = (await convert(fixture(kind, '<w:ind w:firstLine="360"/>', "360", 'Before</w:t><w:br/><w:t>After', '<w:ind w:firstLine="720"/>'), mode))!;
    assert.deepEqual(noteLines(pdf), [{x: 108.1, text: `${kind === "footnote" ? "1" : "i"}Before`}, {x: 90.1, text: "After"}, {x: 126.1, text: "Second paragraph"}]);
  });
  for (const indent of ["-1", "bad", "90000"]) it(`${kind} rejects invalid or unusable first-line indentation atomically (${indent}, ${mode})`, async () => {
    await convert(fixture(kind, `<w:ind w:firstLine="${indent}"/>`), mode, "invalid indent");
  });
}
for (const kind of ["footnote", "endnote"] as const) for (const failure of ["output limit", "cancellation"] as const)
it(`preserves ${kind} source and prior output on ${failure} with first-line indentation`, async () => {
  await convert(fixture(kind, '<w:ind w:firstLine="360"/>'), "command", failure);
});

for (const mode of ["command", "sync"] as const) for (const pageBreakBefore of [false, true])
it(`endnote retains first-line indentation only before the first text across page breaks (${mode}, before=${pageBreakBefore})`, async () => {
  const properties = '<w:ind w:firstLine="360"/>' + (pageBreakBefore ? '<w:pageBreakBefore/>' : "");
  const pdf = (await convert(fixture("endnote", properties, "360", 'Before</w:t><w:br w:type="page"/><w:t>After'), mode))!;
  assert.equal(pdf.pageCount, pageBreakBefore ? 3 : 2);
  const before = pdf.getPage(pageBreakBefore ? 1 : 0).evaluateDisplayList().glyphs;
  const start = before.map(g => g.unicode).join("").lastIndexOf("iBefore");
  assert.ok(start >= 0);
  assert.equal(before[start]!.matrix[4], 108.1);
  const after = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
  assert.equal(after.map(g => g.unicode).join(""), "AfterSecond paragraph");
  assert.equal(after[0]!.matrix[4], 90.1);
});
