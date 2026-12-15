import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/docx-footnote-portions.json" with {type: "json"};

function fixture(sample: typeof samples[number], split = false, paragraph = "", prefix = "", kind = "footnote") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const normal = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/>';
  const font = `<w:rFonts w:ascii="${sample.family}" w:hAnsi="${sample.family}"/><w:sz w:val="${sample.size * 2}"/>`;
  const run = (text: string, extra = "") => `<w:r><w:rPr>${font}${extra}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const before = (split ? [..."t".repeat(sample.count)] : ["t".repeat(sample.count)]).map(text => run(text)).join("");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1800" w:right="1800" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${normal}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${prefix}${before}${run(sample.text.repeat(4), sample.mode === "bold" ? '<w:b/>' : '<w:color w:val="0000FF"/>')}</w:p></w:${kind}></w:${kind}s>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        stdin: toByteSource(""), signal: new AbortController().signal, ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Recorded Matbee LibreOffice WASM 2.7.2. Relative origins isolate portion
// rounding from the separate whole-note origin; glyph paint remains unchanged.
for (const route of ["sync", "command"] as const) for (const sample of samples)
it(`rounds footnote ${sample.family} ${sample.size} ${sample.count} ${sample.text} ${sample.mode} (${route})`, async () => {
  const glyphs = (await convert(fixture(sample), route)).slice(6);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const [text, font, size, color, x] = sample.glyphs[index]!;
    assert.equal(glyph.unicode, text);
    assert.equal(glyph.fontName.split("+").at(-1), font);
    assert.equal(glyph.fontSize, size);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], color);
    assert.equal(glyph.baselineY, glyphs[0]!.baselineY);
    assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - (x as number)) < 0.0001,
      `glyph ${index} advance ${glyph.matrix[4] - glyphs[0]!.matrix[4]}, expected ${x}`);
  }
});

for (const route of ["sync", "async", "file", "command"] as const)
it(`keeps equivalent splits and conversion routes identical (${route})`, async () => {
  const sample = samples[1]!;
  const joined = await convert(fixture(sample), route);
  assert.deepEqual(await convert(fixture(sample, true), route), joined);
  const glyphs = joined.slice(6);
  assert.ok(Math.abs(glyphs[4]!.matrix[4] - glyphs[0]!.matrix[4] - 12.2) < 0.0001);
});

for (const alignment of ["left", "center", "right", "both"] as const)
for (const prefix of ["", '<w:r><w:tab/></w:r>', '<w:r><w:rPr><w:b/></w:rPr><w:t>prefix prefix prefix </w:t></w:r>'])
it(`preserves footnote portions through ${alignment} alignment and ${prefix ? "tab/wrap" : "plain"} layout`, async () => {
  const sample = samples[1]!;
  const paragraph = `<w:jc w:val="${alignment}"/><w:ind w:right="6500"/>`;
  const joined = await convert(fixture(sample, false, paragraph, prefix), "command");
  assert.deepEqual(await convert(fixture(sample, true, paragraph, prefix), "command"), joined);
  const first = joined.find(g => g.unicode === "t")!, blue = joined.find(g => g.color.b === 1)!;
  assert.equal(first.baselineY, blue.baselineY);
  assert.ok(Math.abs(blue.matrix[4] - first.matrix[4] - 12.2) < 0.0001);
});

for (const failure of ["output limit", "cancellation"] as const)
it(`keeps source and prior output intact on footnote ${failure}`, async () => {
  const input = fixture(samples[1]!), fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      stdin: toByteSource(""), signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "command"] as const)
it(`preserves the endnote boundary control (${route})`, async () => {
  const glyphs = (await convert(fixture(samples[1]!, false, "", "", "endnote"), route)).slice(6);
  assert.ok(Math.abs(glyphs[4]!.matrix[4] - glyphs[0]!.matrix[4] - 12.232) < 0.0001);
});
