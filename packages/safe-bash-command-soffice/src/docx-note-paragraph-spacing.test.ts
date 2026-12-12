import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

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
    const error = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, failure ? 1 : 0, error);
    if (failure) assert.ok(error.includes(failure), error);
  }
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  const output = mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  if (failure) { assert.deepEqual(output, previous); return; }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  return {text: glyphs.map(glyph => glyph.unicode).join(""), baselines: [...new Set(glyphs.map(glyph => glyph.baselineY))].slice(-2)};
}

function document(first: string, second: string, defaults = "") {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/></w:r></w:p><w:sectPr/></w:body></w:document>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:after="240"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`,
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="1"><w:p><w:pPr>${first}</w:pPr><w:r><w:footnoteRef/><w:t>First</w:t></w:r></w:p><w:p><w:pPr>${second}</w:pPr><w:r><w:t>Second</w:t></w:r></w:p></w:footnote></w:footnotes>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}

for (const mode of ["command", "sync"] as const) {
  for (const kind of ["footnote", "endnote"] as const) {
    // Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0
    // baselines measured from the top of the 792pt page; no live oracle in tests.
    for (const [variant, footnote, endnote] of [
      ["next-plain", [691.6, 717.45], [136.7, 162.55]],
      ["next-spacing-before", [691.6, 717.45], [142.7, 168.55]],
      ["next-spacing-after", [689.6, 717.45], [136.7, 164.55]],
      ["next-spacing-both", [689.6, 717.45], [142.7, 170.55]],
      ["style-spacing-after", [689.6, 717.45], [136.7, 164.55]],
      ["style-second-before18", [683.6, 717.45], [136.7, 170.55]]
    ] as const) it(`matches recorded WASM ${kind} paragraph spacing: ${variant} (${mode})`, async () => {
      const [source, ...suffix] = variant.split("-");
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-paragraph-spacing/docx-note-paragraph-${source}-${kind}-${suffix.join("-")}.docx`, import.meta.url)));
      const result = (await convert(input, mode))!;
      const marker = kind === "footnote" ? "1" : "i";
      assert.equal(result.text, `Before ${marker}after.Second body paragraph.${marker}Before MARKER afterSecond paragraph`);
      const expected = kind === "footnote" ? footnote : endnote;
      assert.equal(result.baselines.length, 2);
      result.baselines.forEach((y, index) => assert.ok(Math.abs(792 - y - expected[index]!) <= 0.05, `baseline ${index}: ${792 - y}, expected ${expected[index]}`));
    });
  }
  for (const [name, first, second, defaults, gap] of [
    ["basedOn inheritance", '<w:pStyle w:val="Child"/>', "", "", 12],
    ["direct zero overrides inherited after", '<w:pStyle w:val="Child"/><w:spacing w:after="0"/>', "", "", 0],
    ["document defaults and direct reset", "", '<w:spacing w:before="0" w:after="0"/>', '<w:spacing w:after="240"/>', 12],
    ["adjacent before/after collapse", '<w:spacing w:after="240"/>', '<w:spacing w:before="360"/>', "", 18],
    ["first before and final after keep bottom anchor", '<w:spacing w:before="120"/>', '<w:spacing w:after="240"/>', "", 0]
  ] as const) it(`preserves footnote ${name} (${mode})`, async () => {
    const baseline = (await convert(document("", ""), mode))!;
    const result = (await convert(document(first, second, defaults), mode))!;
    assert.equal(result.text, "Body11FirstSecond");
    assert.equal(result.baselines[1], baseline.baselines[1]);
    assert.ok(Math.abs(result.baselines[0]! - baseline.baselines[0]! - gap) < 0.001);
  });
  for (const [spacing, error] of [
    ['w:before="-1"', "Invalid DOCX paragraph spacing"],
    ['w:after="bad"', "Invalid DOCX paragraph spacing"],
    ['w:after="4294967296"', "Invalid DOCX paragraph spacing"],
    ['w:beforeLines="100"', "Unsupported DOCX footnote content: spacing:beforeLines"],
    ['w:afterAutospacing="1"', "Unsupported DOCX footnote content: spacing:afterAutospacing"],
    ['w:line="480" w:lineRule="auto"', "Unsupported DOCX footnote content: spacing:line"]
  ]) it(`preserves source and previous output for unsupported footnote ${spacing} (${mode})`, async () => {
    await convert(document(`<w:spacing ${spacing}/>`, ""), mode,
      mode === "sync" && error === "Invalid DOCX paragraph spacing" ? "Unsupported DOCX footnote" : error);
  });
}
for (const failure of ["output limit", "cancellation"]) it(`preserves spaced footnote source and previous output on ${failure}`, async () => {
  await convert(document('<w:spacing w:after="240"/>', '<w:spacing w:before="360"/>'), "command", failure);
});
