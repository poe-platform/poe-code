import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";
import recorded from "./fixtures/docx-underline-color-kerning.json" with {type: "json"};

function document(sample: typeof recorded[number], underline = "single", middleColors?: (string | undefined)[]) {
  const {family, variant} = sample;
  const split = variant === "internal-underline-color" || variant === "equivalent-split" || middleColors;
  const chunks = [
    {text: "AVAV\u00a0", color: "0000FF"},
    ...(split ? [{text: "To", color: variant === "internal-underline-color" ? "00FF00" : "FF0000"}, {text: "To", color: "FF0000"}] : [{text: "ToTo", color: "FF0000"}]),
    {text: "\u00a0AVAV", color: "0000FF"}
  ];
  const runs = chunks.map(({text, color}, index) => {
    const paint = middleColors ? middleColors[index] : variant === "fixed-color" ? "0000FF" : color;
    return `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}" w:eastAsia="${family}" w:cs="${family}"/><w:spacing w:val="0"/><w:sz w:val="24"/><w:u w:val="${variant === "no-underline" ? "none" : underline}"${paint === undefined ? "" : ` w:color="${paint}"`}/><w:kern w:val="${variant === "kerning-off" ? 0 : 2}"/><w:color w:val="000000"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  }).join("");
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

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, fixed Liberation fonts. Single
// and double exports have identical visible glyph origins and portion spans.
// Stroke spans/colors also come from those recorded PDFs. Ignore only ordinary
// spaces injected by underline painting; NBSP remains a selectable glyph.
for (const route of ["command", "sync"] as const) for (const underline of ["single", "double"])
for (const sample of recorded) it(`completes ${sample.family} ${underline} underline-color portions ${sample.variant} (${route})`, async () => {
  const page = await convert(document(sample, underline), route);
  const glyphs = page.glyphs.filter(glyph => glyph.unicode !== " ");
  assert.equal(glyphs.map(g => g.unicode).join(""), "AVAV\u00a0ToTo\u00a0AVAVSecondbodyparagraph.");
  // No-underline controls were pixel-exact but had small pre-existing origin
  // drift. Preserve those origins instead of claiming they match the reference.
  const expected = sample.variant === "no-underline" ? sample[route === "command" ? "commandX" : "syncX"]! : sample.x;
  for (const [index, glyph] of glyphs.slice(0, 14).entries()) {
    assert.ok(glyph.fontName.endsWith(sample.family === "Arial" ? "LiberationSans" : "LiberationSerif"));
    assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    assert.ok(Math.abs(glyph.matrix[4] - expected[index]!) < 0.0001, `glyph ${index} ${glyph.unicode}: ${glyph.matrix[4]}, expected ${expected[index]}`);
    assert.ok(Math.abs(glyph.baselineY - sample.baseline) < 0.0001);
  }
  const following = glyphs.slice(14);
  assert.ok(Math.abs(following[0]!.matrix[4] - 90.1) < 0.0001);
  assert.ok(following.every(g => Math.abs(g.baselineY - 682.9) < 0.0001 && g.fontSize === 12 && g.fontName.endsWith("LiberationSans")));
  const offsets = underline === "double" ? sample.family === "Arial" ? [0.9, 2.2] : [1, 2.3]
    : [sample.family === "Arial" ? 1.3 : 1.4];
  const width = underline === "double" ? 0.4 : sample.family === "Arial" ? 0.6 : 0.7;
  const baseline = +sample.baseline.toFixed(4);
  const round = (value: number) => +value.toFixed(6);
  assert.deepEqual(page.paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.equal(path.strokeWidth, width);
    assert.deepEqual(path.strokeMatrix?.map(round), [1, 0, 0, 1, round(start.x), baseline]);
    return [round(start.x), round(end.x), path.strokeColor?.r, path.strokeColor?.g, path.strokeColor?.b, round(baseline - start.y)];
  }), sample.spans.flatMap(span => offsets.map(offset => [...span, offset])),
  "each effective color and NBSP owns a complete portion, including both internal To/To portions");
  if (sample.variant === "equivalent-split") assert.deepEqual(page, await convert(document({...sample, variant: "uniform-text"}, underline), route), "equivalent runs retain every glyph and stroke");
});

for (const route of ["command", "sync"] as const)
it(`preserves effective underline-color fallbacks (${route})`, async () => {
  const sample = recorded[0]!;
  const expected = route === "command"
    ? [90.1, 97.216, 104.32, 111.436, 119.45, 122.8, 128.8, 135.473828125, 141.473828125, 148.123828125, 151.473828125, 158.589828125, 165.693828125, 172.809828125]
    : [90.1, 97.216, 104.32, 111.436, 119.45, 122.777734, 128.777734, 135.451562, 141.451562, 148.101563, 151.451562, 158.567563, 165.671562, 172.787562];
  const implicit = await convert(document(sample, "single", ["000000", undefined, "000000", "000000"]), route);
  // Explicit auto paint is white in Writer PDF, distinct from absent color.
  assert.deepEqual(await convert(document(sample, "single", ["000000", "auto", "000000", "000000"]), route),
    await convert(document(sample, "single", ["000000", "FFFFFF", "000000", "000000"]), route));
  for (const [index, glyph] of implicit.glyphs.slice(0, 14).entries())
    assert.ok(Math.abs(glyph.matrix[4] - expected[index]!) < 0.0001, "equivalent effective black must retain its existing origins");
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps underline-colored kerned output atomic on ${failure}`, async t => {
  const input = document(recorded.find(row => row.variant === "internal-underline-color")!);
  const previous = new TextEncoder().encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel color boundary");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let reachedColor = false;
    if (failure === "cancel") {
      const append = RetainedPdf.prototype.append;
      t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
        await append.call(this, value);
        if (typeof value === "string" && value.includes("0 1 0 RG")) {reachedColor = true; controller.abort(reason);}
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
