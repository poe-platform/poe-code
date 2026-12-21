import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";
import recorded from "./fixtures/docx-kerned-family.json" with {type: "json"};
import authoredNames from "./fixtures/docx-authored-font-name.json" with {type: "json"};

function document(sample: typeof recorded[number], firstFamily = "Arial", split = false, pageWidth = 5760, fontSource: "direct" | "defaults" | "style" | "inherited style" = "direct") {
  const fonts = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;
  const namedStyle = fontSource === "style" || fontSource === "inherited style";
  const runs = [{text: sample.text, fonts: fonts(firstFamily)}, {text: sample.tail,
    fonts: namedStyle ? '<w:rStyle w:val="Alias"/>' : fontSource === "defaults" ? "" : fonts(sample.family)}];
  const aliasStyle = `<w:style w:type="character" w:styleId="Alias" w:customStyle="1"><w:name w:val="Font Alias"/>${fontSource === "inherited style" ? '<w:basedOn w:val="Base"/>' : `<w:rPr>${fonts(sample.family)}</w:rPr>`}</w:style>`;
  const baseStyle = `<w:style w:type="character" w:styleId="Base" w:customStyle="1"><w:name w:val="Base Font"/><w:rPr>${fonts(sample.family)}</w:rPr></w:style>`;
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="2"/>${fontSource === "defaults" ? fonts(sample.family) : ""}</w:rPr></w:rPrDefault></w:docDefaults>${namedStyle ? aliasStyle : ""}${fontSource === "inherited style" ? baseStyle : ""}</w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:ind w:left="360"/></w:pPr>${(split ? runs.flatMap(run => [...run.text].map(text => ({...run, text}))) : runs).map(run => `<w:r><w:rPr>${run.fonts}<w:sz w:val="28"/><w:kern w:val="${sample.kern}"/></w:rPr><w:t xml:space="preserve">${run.text}</w:t></w:r>`).join("")}</w:p><w:sectPr><w:pgSz w:w="${pageWidth}" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)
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
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [288, 792]);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, fixed Liberation fonts.
// Float32 trace tolerance remains well below the smallest family-origin drift.
for (const route of ["command", "sync"] as const) for (const sample of recorded)
it(`completes kerned family portions ${sample.id} (${route})`, async () => {
  const page = await convert(document(sample), route);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.text + sample.tail);
  assert.equal(page.paths.length, 0);
  for (const [index, glyph] of page.glyphs.entries()) {
    const first = index < sample.text.length, family = first ? "Arial" : sample.family;
    assert.ok(glyph.fontName.endsWith(family === "Arial" ? "LiberationSans" : family === "Courier New" ? "LiberationMono" : "LiberationSerif"));
    assert.equal(glyph.fontSize, 14);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    const expected = sample.x[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected) < 0.0001, `glyph ${index} ${glyph.unicode}: ${glyph.matrix[4]}, expected ${expected}`);
    assert.ok(Math.abs(glyph.baselineY - sample.baseline) < 0.0001);
  }
});

for (const route of ["command", "sync"] as const)
it(`preserves declared-name controls and continuous equivalent runs (${route})`, async () => {
  const sample = recorded.find(row => row.kern === 2 && row.family === "Arial" && row.text.startsWith(" "))!;
  const expected = await convert(document(sample), route);
  const alias = await convert(document({...sample, family: "arial"}), route);
  assert.deepEqual(alias.glyphs.slice(0, sample.text.length), expected.glyphs.slice(0, sample.text.length));
  // The command completes the authored-name portion. The synchronous route
  // retains its separate source-name import behavior.
  const origin = route === "command" ? 129.300003 : 129.272;
  for (const [index, glyph] of alias.glyphs.slice(sample.text.length).entries()) {
    const original = expected.glyphs[sample.text.length + index]!;
    assert.equal(glyph.fontName, original.fontName);
    assert.equal(glyph.fontSize, original.fontSize);
    assert.equal(glyph.baselineY, original.baselineY);
    assert.equal(glyph.unicode, original.unicode);
    assert.ok(Math.abs(glyph.matrix[4] - origin - (original.matrix[4] - expected.glyphs[sample.text.length]!.matrix[4])) < 0.0001);
  }
  assert.deepEqual(await convert(document(sample, "Arial", true), route), expected);
});

// Recorded direct aliases and properly named custom character-style aliases have
// identical Matbee glyph traces. Canonical Arial character-style entry/exit is a
// separate layout boundary; the exact-name controls above use ordinary runs.
for (const fontSource of ["direct", "defaults", "style"] as const) for (const sample of authoredNames)
it(`completes authored font-name portions ${sample.id} (${fontSource})`, async () => {
  const page = await convert(document(sample, "Arial", false, 5760, fontSource), "command");
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.text + sample.tail);
  assert.equal(page.paths.length, 0);
  for (const [index, glyph] of page.glyphs.entries()) {
    assert.ok(glyph.fontName.endsWith("LiberationSans"));
    assert.equal(glyph.fontSize, 14);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001,
      `glyph ${index} ${glyph.unicode}: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(glyph.baselineY - sample.baseline) < 0.0001);
  }
  assert.deepEqual(await convert(document(sample, "Arial", true, 5760, fontSource), "command"), page);
});

for (const sample of recorded.filter(row => row.family === "Arial" && row.tail === "World"))
it(`keeps exact default font-name portions continuous ${sample.id}`, async () => {
  assert.deepEqual(await convert(document(sample, "Arial", false, 5760, "defaults"), "command"),
    await convert(document(sample), "command"));
});

it("selects an inherited named font alias and honors a direct font override", async () => {
  const sample = authoredNames.find(row => row.kern === 2 && row.text.startsWith(" "))!;
  const inherited = await convert(document(sample, "Arial", false, 5760, "inherited style"), "command");
  assert.deepEqual(inherited, await convert(document(sample), "command"));
  // The explicit prefix remains Arial even when the document default is arial.
  const defaults = await convert(document(sample, "Arial", false, 5760, "defaults"), "command");
  assert.deepEqual(defaults, inherited);
});

for (const route of ["command", "sync"] as const) for (const family of ["Times New Roman", "Courier New"])
it(`keeps reverse ${family} family boundaries independent of equivalent run splits (${route})`, async () => {
  const sample = recorded.find(row => row.kern === 2 && row.family === "Arial" && row.text.startsWith(" "))!;
  const page = await convert(document(sample, family), route);
  assert.deepEqual(await convert(document(sample, family, true), route), page);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.text + sample.tail);
  assert.ok(page.glyphs.slice(sample.text.length).every(g => g.fontName.endsWith("LiberationSans") && g.fontSize === 14));
});

for (const family of ["Times New Roman", "arial"]) for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps kerned ${family} boundary output atomic on ${failure}`, async t => {
  const sample = [...recorded, ...authoredNames].find(row => row.kern === 2 && row.family === family)!;
  const input = document(sample);
  const previous = new TextEncoder().encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel family boundary");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let reachedFamily = false;
    if (failure === "cancel") {
      const append = RetainedPdf.prototype.append;
      let paintedGlyphs = 0;
      t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
        await append.call(this, value);
        if (typeof value === "string" && value.includes(" 14 Tf\n") && ++paintedGlyphs === sample.text.length + 1) {
          reachedFamily = true; controller.abort(reason);
        }
      });
    }
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.ok(reachedFamily);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const kern of [0, 2]) it(`fits the following word using the outgoing family pair (kern=${kern})`, () => {
  const sample = {...recorded[0]!, text: "A", tail: "V X", family: "Times New Roman", kern};
  // 32pt content width: the 1.04pt outgoing pair is decisive for the final X.
  const input = document(sample, "Arial", false, 3880), original = input.slice();
  const files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const lines = new Map<number, string>();
  for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs)
    lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trim()), kern ? ["AV X"] : ["AV", "X"]);
  assert.deepEqual(input, original);
});
