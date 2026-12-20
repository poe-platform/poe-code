import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-pdf-autonum-roman/expected.json" with {type: "json"};
import alphabeticReferences from "./fixtures/docx-pdf-autonum-alphabetic.json" with {type: "json"};
import arabicReferences from "./fixtures/docx-pdf-autonum-arabic.json" with {type: "json"};

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(createHash("sha256").update(await readFuseFile(fs, "/input.docx")).digest("hex"), createHash("sha256").update(input).digest("hex"));
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Direct PDF formats the authored 91/92/93, without incrementing AutoNr.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1,
// DomainMapper_Impl.cxx:6698-6720 handleAutoNum attaches the sequence master and
// applies the numbering type. This is not independent exact-build attestation.
// Glyph origins were extracted from recorded PDFs; no live oracle runs in CI.
for (const reference of [...references, ...alphabeticReferences, ...arabicReferences]) it(`formats recorded body AUTONUM PDF caches: ${reference.name}`, async () => {
  const input = readFileSync(new URL(`./fixtures/docx-odt-autonum/${reference.name}.docx`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, reference.pages.length);
  for (const [index, expected] of reference.pages.entries()) {
    const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    for (const [at, glyph] of glyphs.entries()) {
      const [x, y] = expected.origins[at]!;
      assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.0002, `glyph ${at}: x=${glyph.matrix[4]}, expected ${x}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - y!) < 0.0002, "unchanged baseline");
      assert.equal(glyph.fontName, "LiberationSans");
      assert.equal(glyph.fontSize, 12);
    }
  }
});

// MERGEFORMAT retains its original direct PDF runs and authored values.
for (const spelling of ["MERGEFORMAT"]) it(`preserves exact default-format AUTONUM PDF bytes: ${spelling}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-autonum/autonum-simple-${spelling}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const output = files.get("/source.pdf")!;
  assert.equal(createHash("sha256").update(output).digest("hex"), "8d688ede9a93aefcccf4cbf1744992a5c7e059cb6b2a5fd175e7172c1594f074");
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 2);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()),
    ["Decision: 91 End.\nDecision: 92 End.\nDecision: 93 End.", "Body page two."]);
});

const properties = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/><w:b/><w:color w:val="663399"/></w:rPr>';
const run = (value: string) => `<w:r>${properties}<w:t>${value}</w:t></w:r>`;
function field(cache: string[], complex: boolean, instruction = 'AUTONUM \\* ROMAN') {
  return complex
    ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction.slice(0, 8)}</w:instrText></w:r><w:r><w:instrText>${instruction.slice(8)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache.map(run).join("")}<w:r>${properties}<w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${cache.map(run).join("")}</w:fldSimple>`;
}
function document(body: string) {
  const parts = readZipArchiveEntries(readFileSync(new URL("./fixtures/docx-odt-autonum/autonum-body-simple.docx", import.meta.url)));
  parts.set("word/document.xml", new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`));
  return createStoredZipArchive(Object.fromEntries(parts));
}

// Derived simple/complex and split-cache controls supplement the recordings.
for (const [format, expected, mixedExpected] of [["ROMAN", "A/XCI/XCII/XCIII/Z", "XCI/1/92/93/XCIV"], ["roman", "A/xci/xcii/xciii/Z", "xci/1/92/93/xciv"], ["ALPHABETIC", "A/CM/CN/CO/Z", "CM/1/92/93/CP"], ["alphabetic", "A/cm/cn/co/Z", "cm/1/92/93/cp"], ["ARABIC", "A/91/92/93/Z", "91/1/92/93/94"], ["arabic", "A/91/92/93/Z", "91/1/92/93/94"]] as const)
for (const complex of [false, true]) it(`formats whole cached values and keeps neighboring sequences independent (${format}, ${complex})`, async () => {
  const instruction = `AUTONUM \\* ${format}`;
  const whole = await convert(document(run("A/") + field(["91"], complex, instruction) + run("/") + field(["92"], complex, instruction) + run("/") + field(["93"], complex, instruction) + run("/Z")));
  const split = await convert(document(run("A/") + field(["9", "1"], complex, instruction) + run("/") + field(["9", "2"], complex, instruction) + run("/") + field(["9", "3"], complex, instruction) + run("/Z")));
  if (format === "ARABIC" || format === "arabic") {
    const explicit = await convert(document(run("A/") + field(["91"], complex, 'AUTONUM \\* Arabic') + run("/") + field(["92"], complex, 'AUTONUM \\* Arabic') + run("/") + field(["93"], complex, 'AUTONUM \\* Arabic') + run("/Z")));
    assert.deepEqual(split.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.matrix), explicit.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.matrix));
  }
  const glyphs = split.getPage(0).evaluateDisplayList().glyphs, control = whole.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected);
  for (const [index, glyph] of glyphs.entries()) {
    assert.deepEqual(glyph.matrix, control[index]!.matrix);
    assert.equal(glyph.fontName, "LiberationSans-Bold");
    assert.equal(glyph.fontSize, 10);
    assert.deepEqual(glyph.color, {r: 0.4, g: 0.2, b: 0.6});
  }
  const mixed = await convert(document(field(["91"], complex, instruction) + run("/") + field(["stale"], complex, "SEQ AutoNr") + run("/")
    + field(["92"], complex, "AUTONUM") + run("/") + field(["93"], complex, 'AUTONUM \\* Arabic') + run("/") + field(["94"], complex, instruction)));
  assert.equal(mixed.getPage(0).extractText().trim(), mixedExpected);
});

for (const [format, display] of [["ROMAN", "XCI"], ["roman", "xci"], ["ALPHABETIC", "CM"], ["alphabetic", "cm"], ["ARABIC", "91"], ["arabic", "91"]] as const)
for (const mode of ["storage", "cancel storage", "cancel publication", "output limit", "expansion limit"] as const)
if (mode !== "expansion limit" || format === "ROMAN" || format === "roman")
it(`bounds AUTONUM storage and preserves atomic output (${format}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field([mode === "expansion limit" ? "17000000" : "9", mode === "expansion limit" ? "" : "1"], true, `AUTONUM \\* ${format}`) + run("Z"));
  const saved = new TextEncoder().encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    const text = new TextDecoder().decode(bytes);
    if (format === "ARABIC" || format === "arabic" ? text.includes('"formulaFromCache":true') : text === display) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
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
    if (mode === "storage" || mode === "expansion limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "storage" ? "conversion failed: storage" : "Roman list number exceeds supported range"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    if (mode !== "expansion limit") assert.ok(reached, "exercised AUTONUM retention or formatting");
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

// Positional letters stay small even at the largest supported authored integer.
for (const complex of [false, true]) it(`bounds alphabetic cache parsing without rounding (${complex})`, async () => {
  const pdf = await convert(document(field(["9007199254740991"], complex, 'AUTONUM \\* ALPHABETIC') + run("/")
    + field(["9007199254740991"], complex, 'AUTONUM \\* alphabetic') + run("/")
    + field(["9007199254740992"], complex, 'AUTONUM \\* ALPHABETIC') + run("/")
    + field(["0"], complex, 'AUTONUM \\* alphabetic') + run("/")
    + field(["stale"], complex, 'AUTONUM \\* ALPHABETIC')));
  assert.equal(pdf.getPage(0).extractText().trim(), "BKTXHSOGHKKE/bktxhsoghkke/9007199254740992/0/stale");
});
