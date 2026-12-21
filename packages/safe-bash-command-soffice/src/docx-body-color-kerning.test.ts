import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";
import recorded from "./fixtures/docx-body-color-kerning.json" with {type: "json"};

function document(sample: typeof recorded[number], split = false) {
  const {family, repetitions, colored, separator} = sample;
  const gap = separator === "nbsp" ? "\u00a0" : separator === "space" ? " " : "";
  const chunks = Array.from({length: repetitions}, () => [
    {text: `AVAV${gap}`, color: "000000"}, {text: "ToTo", color: colored ? "FF0000" : "000000"}, {text: `${gap}AVAV`, color: "000000"}
  ]).flat();
  const runs = (split ? chunks.flatMap(run => [...run.text].map(text => ({...run, text}))) : chunks)
    .map(({text, color}) => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}" w:eastAsia="${family}" w:cs="${family}"/><w:spacing w:val="0"/><w:sz w:val="24"/><w:u w:val="none"/><w:kern w:val="2"/><w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style></w:styles>'),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="left"/></w:pPr>${runs}</w:p><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Second body paragraph.</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    let bytes: Uint8Array;
    if (route === "sync") {
      const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.docx"), original);
      bytes = files.get("/output/input.pdf")!;
    } else {
      await writeFuseFile(fs, "/input.docx", input);
      const read = fs.read.bind(fs), write = fs.write!.bind(fs);
      fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
      fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(value) {stderr += new TextDecoder().decode(value);}}});
      assert.equal(result.exitCode, 0, stderr);
      fs.read = read; fs.write = write;
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
      bytes = await readFuseFile(fs, "/output/input.pdf");
    }
    assert.deepEqual(input, original);
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [612, 792]);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten glyph origins,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, fixed Liberation fonts.
// Ordinary spaces may be omitted by PDF extraction; NBSP remains a real glyph.
// The tolerance covers float32 trace precision, below the smallest reported drift.
for (const route of ["command", "sync"] as const) for (const sample of recorded)
it(`completes body kerning portions ${sample.id} (${route})`, async () => {
  const page = await convert(document(sample), route);
  assert.equal(page.paths.length, 0);
  const glyphs = page.glyphs.filter(glyph => glyph.unicode !== " ");
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.text + "Secondbodyparagraph.");
  for (const [index, glyph] of glyphs.slice(0, sample.text.length).entries()) {
    assert.ok(glyph.fontName.endsWith(sample.family === "Arial" ? "LiberationSans" : "LiberationSerif"));
    assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    assert.deepEqual(glyph.color, {r: sample.colored && (glyph.unicode === "T" || glyph.unicode === "o") ? 1 : 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index} ${glyph.unicode}: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(glyph.baselineY - sample.baseline) < 0.0001);
  }
  const following = glyphs.slice(sample.text.length);
  assert.ok(Math.abs(following[0]!.matrix[4] - 90.1) < 0.0001);
  assert.ok(following.every(g => Math.abs(g.baselineY - 682.9) < 0.0001 && g.fontSize === 12 && g.fontName.endsWith("LiberationSans")));
});

for (const route of ["command", "sync"] as const) for (const family of ["Arial", "Times New Roman"])
it(`keeps equivalent kerned color runs continuous in ${family} (${route})`, async () => {
  const sample = recorded.find(row => row.family === family && row.colored && row.repetitions === 3 && row.separator === "none")!;
  assert.deepEqual(await convert(document(sample, true), route), await convert(document(sample), route));
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps colored kerned output atomic on ${failure}`, async t => {
  const input = document(recorded.find(row => row.colored && row.repetitions === 3 && row.separator === "space")!);
  const previous = new TextEncoder().encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel color boundary");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let reachedColor = false;
    if (failure === "cancel") {
      const append = RetainedPdf.prototype.append;
      t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
        await append.call(this, value);
        if (value === "1 0 0 rg\n") {reachedColor = true; controller.abort(reason);}
      });
    }
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.ok(reachedColor);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
