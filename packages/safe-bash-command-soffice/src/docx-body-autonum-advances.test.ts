import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import measurements from "./fixtures/docx-body-autonum-advances/metrics.json" with {type: "json"};

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(createHash("sha256").update(await readFuseFile(fs, "/input.docx")).digest("hex"), createHash("sha256").update(original).digest("hex"));
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

// Actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Recorded origins distinguish each completed field from its painted glyphs.
// The literal control and ordinary second pages were already pixel-exact.
for (const sample of measurements) it(`keeps recorded body AUTONUM advances: ${sample.name}`, async () => {
  const input = readFileSync(new URL(`./fixtures/docx-body-autonum-advances/${sample.name}.docx`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, expected] of sample.pages.entries()) {
    const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    for (const [at, glyph] of glyphs.entries()) {
      const [x, y] = expected.origins[at]!;
      assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.0001, `glyph ${at}: x=${glyph.matrix[4]}, expected ${x}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - y!) < 0.0001, "unchanged baseline");
      assert.equal(glyph.fontName, "LiberationSans");
      assert.equal(glyph.fontSize, index ? 12 : 10);
      if (!index) assert.ok(Math.abs(glyph.advanceWidth - (glyph.unicode === "2" ? 5.56 : 6.10)) < 0.000001, "font paint widths stay unchanged");
    }
  }
});

const properties = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/></w:rPr>';
const run = (text: string, style = properties) => `<w:r>${style}<w:t>${text}</w:t></w:r>`;
function field(cache: string[], complex: boolean, instruction = "AUTONUM", style = properties) {
  return complex
    ? `<w:r>${style}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${style}<w:instrText>${instruction}</w:instrText></w:r><w:r>${style}<w:fldChar w:fldCharType="separate"/></w:r>${cache.map(text => run(text, style)).join("")}<w:r>${style}<w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${cache.map(text => run(text, style)).join("")}</w:fldSimple>`;
}
function document(body: string) {
  const parts = readZipArchiveEntries(readFileSync(new URL("./fixtures/docx-body-autonum-advances/field-1.docx", import.meta.url)));
  parts.set("word/document.xml", new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`));
  return createStoredZipArchive(Object.fromEntries(parts));
}

// Derived portion controls, not additional live-oracle recordings. Three glyphs
// at 1139/2048 em and 10pt occupy 16.7pt after rounding the complete field once.
// Separately completed single-glyph fields occupy 5.55pt each.
// Explanatory LibreOffice source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1,
// sw/source/core/text/porfld.cxx: SwFieldPortion::GetTextSize measures the
// expansion as a portion. This source is not an attestation of the WASM build.
for (const complex of [false, true])
  for (const split of [false, true]) it(`rounds an entire body field, including split caches (${complex}, ${split})`, async () => {
    const pdf = await convert(document(field(split ? ["2", "2", "2"] : ["222"], complex) + run("Z")));
    const {glyphs} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "222Z");
    assert.ok(Math.abs(glyphs[3]!.matrix[4] - glyphs[0]!.matrix[4] - 16.7) < 0.000001);
    for (const [index, glyph] of glyphs.slice(0, 3).entries()) {
      assert.ok(Math.abs(glyph.advanceWidth - 5.56) < 0.000001);
      assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - index * 5.56) < 0.000001, "internal glyph origins are not rounded to field widths");
    }
  });

for (const complex of [false, true]) it(`rounds adjacent body fields independently (${complex})`, async () => {
  const pdf = await convert(document(["AUTONUM", "AUTONUMLGL \\* Arabic", "AUTONUMOUT \\* Arabic"].map(instruction => field(["2"], complex, instruction)).join("") + run("Z")));
  const {glyphs} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "222Z");
  for (let index = 1; index < glyphs.length; index++)
    assert.ok(Math.abs(glyphs[index]!.matrix[4] - glyphs[0]!.matrix[4] - index * 5.55) < 0.000001);
});

for (const mode of ["storage", "cancel retention", "cancel publication", "output limit"] as const)
it(`keeps AUTONUM PDF field retention bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field(["2", "22"], true) + run("Z")), saved = new TextEncoder().encode("previous PDF");
  const scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes).includes('"documentField":{"name":"sequence"')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel retention") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", saved);
    const pending = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached, "exercised PDF AUTONUM retention");
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

// Derived controls exercise other digits and ordinary literals without rounding
// every glyph. These are invariants, not additional live-oracle measurements.
for (const complex of [false, true]) it(`keeps arbitrary literal widths around a numeric field (${complex})`, async () => {
  const pdf = await convert(document(run("Wi37") + field(["1", "35"], complex) + run("m8Z")));
  const literal = await convert(document(run("Wi37135m8Z")));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const control = literal.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Wi37135m8Z");
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.advanceWidth - control[index]!.advanceWidth) < 1e-9);
    if (index < 4) assert.equal(glyph.matrix[4], control[index]!.matrix[4]);
  }
  assert.ok(Math.abs(glyphs[7]!.matrix[4] - glyphs[4]!.matrix[4] - 16.7) < 0.000001);
  assert.ok(Math.abs(glyphs[9]!.matrix[4] - glyphs[7]!.matrix[4] - (control[9]!.matrix[4] - control[7]!.matrix[4])) < 0.000001);
});

for (const extra of ['<w:spacing w:val="12"/>', '<w:spacing w:val="-12"/>', '<w:w w:val="150"/>', '<w:w w:val="50"/><w:spacing w:val="12"/>'])
it(`keeps AUTONUM spacing and scaling across split caches: ${extra}`, async () => {
  const style = properties.replace("</w:rPr>", extra + "</w:rPr>");
  const literal = (await convert(document(run("135", style)))).getPage(0).evaluateDisplayList().glyphs;
  const whole = (await convert(document(field(["135"], false, "AUTONUM", style) + run("Z", style)))).getPage(0).evaluateDisplayList().glyphs;
  const split = (await convert(document(field(["1", "3", "5"], true, "AUTONUM", style) + run("Z", style)))).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(split.map(glyph => glyph.unicode).join(""), "135Z");
  for (const [index, glyph] of split.entries()) {
    assert.ok(Math.abs(glyph.advanceWidth - whole[index]!.advanceWidth) < 1e-9);
    for (const [at, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - whole[index]!.matrix[at]!) < 1e-9);
  }
  for (const [index, glyph] of literal.entries()) {
    assert.ok(Math.abs(whole[index]!.advanceWidth - glyph.advanceWidth) < 1e-9);
    assert.deepEqual(whole[index]!.matrix, glyph.matrix);
  }
});

for (const complex of [false, true]) it(`keeps cached AUTONUM independent of evaluated SEQ fields (${complex})`, async () => {
  const pdf = await convert(document(field(["91"], complex) + run("/") + field(["stale"], complex, "SEQ AutoNr") + run("/") + field(["9", "2"], complex, "AUTONUMOUT")));
  assert.equal(pdf.getPage(0).extractText().trim(), "91/1/92");
});
