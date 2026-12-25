import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

function document(kind: "footnote" | "endnote", content: string) {
  const encode = (text: string) => new TextEncoder().encode(text);
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/settings.xml": encode(`<w:settings xmlns:w="${w}"><w:defaultTabStop w:val="720"/></w:settings>`),
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${content}</w:p></w:${kind}></w:${kind}s>`)
  });
}

async function convert(input: Uint8Array, mode: "command" | "sync", failure?: "output limit" | "cancellation") {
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
  if (failure) {
    await assert.rejects(execute, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } else {
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await execute();
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  }
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  if (failure) return;
  return PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
}

for (const kind of ["footnote", "endnote"] as const) {
  const marker = kind === "footnote" ? "1" : "i";
  for (const mode of ["command", "sync"] as const) {
    it(`preserves recorded WASM ${kind} tab glyph positions (${mode})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-tabs/docx-note-character-next-${kind}-tab.docx`, import.meta.url)));
      const pdf = (await convert(input, mode))!;
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const text = glyphs.map(glyph => glyph.unicode).join("");
      assert.equal(text, `Before ${marker}after.Second body paragraph.${marker}BeforeAfter`);
      const note = glyphs.slice(text.lastIndexOf(`${marker}Before`));
      // @matbee/libreoffice-converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0:
      // label x=90.1; After x=162.1; y from top=717.45 (footnote), 136.7 (endnote).
      assert.ok(Math.abs(note[0]!.matrix[4] - 90.1) <= 0.11);
      assert.ok(Math.abs(note[7]!.matrix[4] - 162.1) <= 0.11);
      assert.equal(new Set(note.map(glyph => glyph.baselineY)).size, 1);
      assert.ok(Math.abs(792 - note[0]!.baselineY - (kind === "footnote" ? 717.45 : 136.7)) <= 0.11);
    });

    for (const [name, content, expected, positions] of [
      ["plain control", "<w:r><w:t>BeforeAfter</w:t></w:r>", "BeforeAfter", []],
      ["successive tabs across runs", '<w:r><w:tab/><w:t>A</w:t><w:tab/></w:r><w:r><w:rPr><w:sz w:val="36"/></w:rPr><w:tab/><w:t>Bé</w:t><w:tab/><w:t>C</w:t></w:r>', "ABéC", [["A", 126], ["B", 198], ["C", 234]]],
      ["paragraph reset", '<w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r></w:p><w:p><w:r><w:tab/><w:t>C</w:t></w:r>', "ABC", [["B", 126], ["C", 126]]],
      ["paragraph reset at right edge", '<w:r><w:t>A</w:t></w:r></w:p><w:p><w:r>' + '<w:tab/>'.repeat(20) + '<w:t>B</w:t></w:r>', "AB", [["B", 90]]]
    ] as const) it(`lays out ${kind} ${name} (${mode})`, async () => {
      const pdf = (await convert(document(kind, content), mode))!;
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      // A wrapped tab-only line may retain a blank paint glyph; tabs add no authored text.
      assert.equal(glyphs.map(glyph => glyph.unicode.trim()).join(""), `Body${marker}${marker}${expected}`);
      const note = glyphs.slice(5);
      for (const [character, x] of positions) assert.equal(note.find(glyph => glyph.unicode === character)!.matrix[4], x + 0.1);
      if (name.startsWith("paragraph reset")) assert.ok(note.at(-1)!.baselineY < note[0]!.baselineY);
      else assert.equal(new Set(note.map(glyph => glyph.baselineY)).size, 1);
      if (name === "successive tabs across runs") {
        assert.equal(note.find(glyph => glyph.unicode === "B")!.fontSize, 18);
        assert.equal(note.find(glyph => glyph.unicode === "C")!.fontSize, 18);
      }
    });
  }
  for (const failure of ["output limit", "cancellation"] as const) it(`preserves tabbed ${kind} source and previous output on ${failure}`, async () => {
    await convert(document(kind, "<w:r><w:t>Before</w:t><w:tab/><w:t>After</w:t></w:r>"), "command", failure);
  });
}
