import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-note-character-spacing/metrics.json" with {type: "json"};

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
// Origins recorded from the attached LibreOffice WASM 24.8.8 PDFs.
for (const route of ["command", "async", "sync"] as const) for (const sample of measurements)
it(`note character spacing: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-character-spacing/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route), hs = glyphs.filter(g => g.unicode === "H");
  assert.equal(hs.length, sample.origins.length);
  // The unspaced control also accumulates up to 0.25pt of font-device rounding across a line.
  for (const [index, glyph] of hs.entries()) {
    assert.equal(glyph.fontSize, sample.size);
    assert.equal(glyph.fontName, "LiberationSans");
    assert.deepEqual(glyph.matrix.slice(0, 4), hs[0]!.matrix.slice(0, 4));
    const expected = sample.origins[index]!;
    if (index && expected[1] === sample.origins[index - 1]![1])
      assert.ok(Math.abs(glyph.matrix[4] - hs[index - 1]!.matrix[4] - expected[0]! + sample.origins[index - 1]![0]!) < 0.025, `H ${index} pair advance`);
    assert.ok(Math.abs(glyph.matrix[4] - hs[0]!.matrix[4] - expected[0]!) < 0.3, `H ${index} horizontal origin ${glyph.matrix[4] - hs[0]!.matrix[4]} expected ${expected[0]}`);
    assert.ok(Math.abs(glyph.baselineY - hs[0]!.baselineY - expected[1]!) < 0.15, `H ${index} line/baseline`);
  }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", spacing: string) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/><w:t>AA</w:t></w:r>${`<w:r><w:rPr><w:spacing w:val="${spacing}"/><w:color w:val="0000FF"/></w:rPr><w:t>H</w:t></w:r>`.repeat(2)}<w:r><w:t>ZZ</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const spacing of [-20, 40])
it(`${kind} tracking keeps labels, neighboring advances and glyph size (${route}, ${spacing})`, async () => {
  const control = await convert(note(kind, "0"), route), spaced = await convert(note(kind, String(spacing)), route);
  assert.equal(spaced.map(g => g.unicode).join(""), control.map(g => g.unicode).join(""));
  const start = spaced.findIndex(g => g.unicode === "H");
  for (const [index, glyph] of spaced.entries()) {
    const original = control[index]!;
    assert.equal(glyph.fontName, original.fontName);
    assert.equal(glyph.fontSize, original.fontSize);
    assert.equal(glyph.baselineY, original.baselineY);
    // Untracked HH advances 17.35pt; tracked text retains its 17.328pt layout.
    const shift = (index <= start ? 0 : spacing < 0 ? -0.996 : index === start + 1 ? 1.992 : 3.984) - (index > start + 1 ? 0.022 : 0);
    assert.ok(Math.abs(glyph.matrix[4] - original.matrix[4] - shift) < 0.001);
  }
});
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["invalid spacing", "output limit", "cancellation"] as const)
it(`${kind} tracking preserves source and previous output on ${failure}`, async () => {
  const input = note(kind, failure === "invalid spacing" ? "1.5" : "-20");
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    let stderr = "";
    const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "output limit" || failure === "cancellation") await assert.rejects(async () => result,
      failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      assert.equal((await result).exitCode, 1);
      assert.ok(stderr.includes("Invalid DOCX character spacing"), stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
