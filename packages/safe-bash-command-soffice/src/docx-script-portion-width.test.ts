import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/docx-script-portion-width.json" with {type: "json"};

function fixture(sample: typeof samples[number], split = false, after = "after.") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const font = `<w:rFonts w:ascii="${sample.family}" w:hAnsi="${sample.family}"/>`;
  const normal = `${font}<w:sz w:val="24"/>`;
  const script = `${font}<w:sz w:val="${sample.size * 2}"/><w:vertAlign w:val="${sample.alignment}"/>`;
  const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const marker = sample.mode === "note" ? `<w:r><w:rPr>${script}</w:rPr><w:${sample.kind}Reference w:id="1"/></w:r>`
    : (split ? [...sample.text] : [sample.text]).map(text => run(text, script)).join("");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p>${run("Before ", normal)}${marker}${run(after, normal)}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1800" w:right="1800" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${normal}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    ...(sample.mode === "note" ? {
      "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${sample.kind}s" Target="${sample.kind}s.xml"/></Relationships>`,
      [`word/${sample.kind}s.xml`]: `<w:${sample.kind}s ${ns}><w:${sample.kind} w:id="1"><w:p><w:r><w:${sample.kind}Ref/></w:r>${run("NOTE", normal)}</w:p></w:${sample.kind}></w:${sample.kind}s>`
    } : {})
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

// Recorded Matbee LibreOffice WASM 2.7.2 portion advances. Round the cumulative
// endpoint once: Arial 12pt "11" is 7.75pt, not two individually rounded 3.85pt glyphs.
for (const route of ["command", "sync"] as const) for (const sample of samples)
it(`rounds completed ${sample.alignment} ${sample.family} ${sample.size} ${sample.kind} ${sample.mode} ${sample.text} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  const start = 7, end = start + sample.text.length;
  assert.equal(glyphs.slice(0, end + 6).map(g => g.unicode).join(""), `Before ${sample.text}after.`);
  assert.ok(Math.abs(glyphs[end]!.matrix[4] - glyphs[start]!.matrix[4] - sample.advance) < 0.0001,
    `advance ${glyphs[end]!.matrix[4] - glyphs[start]!.matrix[4]}, expected ${sample.advance}`);
  for (const glyph of glyphs.slice(start, end)) {
    assert.equal(glyph.fontSize, sample.paintSize);
    assert.ok(Math.abs(glyph.baselineY - glyphs[0]!.baselineY - sample.rise) < 0.0001);
  }
  assert.ok([...glyphs.slice(0, start), ...glyphs.slice(end, end + 6)].every(g => g.fontSize === 12 && g.baselineY === glyphs[0]!.baselineY));
});

for (const route of ["command", "sync"] as const) for (const text of ["11", "iii"])
it(`shares a script portion across equivalent XML runs: ${text} (${route})`, async () => {
  const sample = samples.find(s => s.family === "Arial" && s.size === 12 && s.text === text)!;
  const joined = await convert(fixture(sample), route), split = await convert(fixture(sample, true), route);
  assert.deepEqual(split, joined);
  const terminal = await convert(fixture(sample, false, ""), route);
  assert.deepEqual(joined.slice(0, terminal.length), terminal, "following text does not change prefix or script glyph paint");
});

for (const route of ["async", "file"] as const)
it(`keeps script portion advance API parity (${route})`, async () => {
  const sample = samples.find(s => s.family === "Courier New" && s.text === "iii")!;
  const input = fixture(sample);
  assert.deepEqual(await convert(input, route), await convert(input, "command"));
});

for (const route of ["command", "sync"] as const)
it(`rounds a script portion before a normal separator space (${route})`, async () => {
  const sample = samples.find(s => s.family === "Arial" && s.size === 12 && s.text === "11")!;
  const glyphs = await convert(fixture(sample, false, " after."), route);
  assert.equal(glyphs[9]!.unicode, " ");
  assert.ok(Math.abs(glyphs[9]!.matrix[4] - glyphs[7]!.matrix[4] - sample.advance) < 0.0001);
});
