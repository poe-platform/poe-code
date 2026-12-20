import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-story-autonum/pdf.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Direct PDF repeats authored 91/92/93 in the original story on both pages,
// including the explicit case-sensitive Arabic numeric switch.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl.cxx:6698–6720,7702–7705 attaches all three aliases to AutoNr.
// This is source context, not independent exact-build attestation. No live oracle in CI.
for (const reference of references) it(`renders recorded story AUTONUM caches: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-autonum/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, reference.pages.length);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().split("\n").filter(Boolean)), reference.pages);
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    const body = glyphs.find(glyph => glyph.unicode === "B")!;
    const starts = glyphs.filter(glyph => glyph.unicode === "D");
    assert.equal(starts.length, 3);
    assert.ok(starts.every(glyph => reference.name.includes("header") ? glyph.baselineY > body.baselineY : glyph.baselineY < body.baselineY));
    assert.ok(glyphs.every(glyph => glyph.fontName === "LiberationSans" && glyph.fontSize === 12));
    const positions = glyphs.filter(glyph => ["D", "B", "9", "E"].includes(glyph.unicode));
    assert.equal(positions.length, reference.origins[index]!.length);
    for (const [at, glyph] of positions.entries()) {
      const [x, y] = reference.origins[index]![at]!;
      assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.051, `glyph ${at}: x=${glyph.matrix[4]}, expected ${x}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - y!) < 0.051, `glyph ${at}: baseline=${page.height - glyph.baselineY}, expected ${y}`);
    }
  }
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const properties = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/><w:b/><w:color w:val="663399"/></w:rPr>';
const run = (value: string) => `<w:r>${properties}<w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string[], complex: boolean) {
  return complex
    ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache.map(run).join("")}<w:r>${properties}<w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache.map(run).join("")}</w:fldSimple>`;
}
function document(story: string, kind = "header", body = run("Body")) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${body}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}1.xml"/></Relationships>`),
    [`word/${kind}1.xml`]: encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}><w:p>${story}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}

// Derived invariants supplement the recorded simple-header/complex-footer cases.
for (const suffix of ["", " \\* Arabic", " \\* ROMAN", " \\* roman", " \\* ALPHABETIC", " \\* alphabetic"])
for (const complex of [false, true]) for (const kind of ["header", "footer"])
it(`keeps split story AUTONUM caches and named SEQ evaluation independent (${kind}, ${complex}, ${suffix || "bare"})`, async () => {
  const story = run("A/") + field("AUTONUM" + suffix, ["9", "1"], complex) + run("/")
    + field("SEQ AutoNr", ["stale"], complex) + run("/") + field("AUTONUMLGL" + suffix, ["9", "2"], complex) + run("/")
    + field("SEQ AutoNr", ["stale"], complex) + run("/") + field("AUTONUMOUT" + suffix, ["9", "3"], complex) + run("/Z");
  const pdf = await convert(document(story, kind));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(text.split("Body").join(""), suffix.endsWith("ROMAN") ? "A/XCI/1/XCII/2/XCIII/Z" : suffix.endsWith("roman") ? "A/xci/1/xcii/2/xciii/Z" : suffix.endsWith("ALPHABETIC") ? "A/CM/1/CN/2/CO/Z" : suffix.endsWith("alphabetic") ? "A/cm/1/cn/2/co/Z" : "A/91/1/92/2/93/Z");
  for (const glyph of glyphs) {
    assert.equal(glyph.fontName, "LiberationSans-Bold");
    assert.equal(glyph.fontSize, 10);
    assert.deepEqual(glyph.color, {r: 0.4, g: 0.2, b: 0.6});
  }
  if (suffix && !suffix.endsWith("Arabic")) return;
  const empty = await convert(document(run("A/") + field("AUTONUM" + suffix, [], complex) + field("AUTONUMLGL" + suffix, ["9007199254740993"], complex) + run("/Z"), kind));
  assert.equal(empty.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("").split("Body").join(""), "A/9007199254740993/Z");
});

for (const complex of [false, true]) it(`rejects unsupported story AUTONUM switches and oversized caches atomically (${complex})`, async () => {
  for (const instruction of ['AUTONUM \\* Alphabetic', 'AUTONUM \\* ALPHABETIC extra', 'AUTONUM \\* alphabetic'.padEnd(257), 'AUTONUM extra', 'AUTONUM \\* ARABIC', 'AUTONUM \\* arabic', 'AUTONUM \\* MERGEFORMAT', 'AUTONUM \\* Arabic \\* MERGEFORMAT', 'AUTONUM \\* MERGEFORMAT \\* Arabic', 'AUTONUM \\* ROMAN extra', 'AUTONUM \\* roman extra', 'AUTONUM \\* Arabic extra', 'AUTONUMLGL \\r 7', 'AUTONUMOUT \\* UNKNOWN', 'AUTONUM'.padEnd(257), 'AUTONUM \\* Arabic'.padEnd(257), "AUTONUM", 'AUTONUM \\* Arabic', 'AUTONUM \\* ALPHABETIC', 'AUTONUM \\* alphabetic']) {
    const oversizedCache = ["AUTONUM", 'AUTONUM \\* Arabic', 'AUTONUM \\* ALPHABETIC', 'AUTONUM \\* alphabetic'].includes(instruction);
    const input = document(field(instruction, [oversizedCache ? "cache ".repeat(10000) : "91"], complex));
    const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(oversizedCache ? "header/footer does not fit on the page" : "field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.pdf"), saved);
  }
});

for (const suffix of ["", " \\* Arabic", " \\* ROMAN", " \\* roman", " \\* ALPHABETIC", " \\* alphabetic"])
for (const mode of ["storage", "cancel retention", "cancel publication", "output limit", "expansion limit"] as const)
if (mode !== "expansion limit" || suffix.endsWith("ROMAN") || suffix.endsWith("roman"))
it(`keeps story AUTONUM PDF bounded and output atomic (${mode}, ${suffix || "bare"})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const decimal = suffix === "" || suffix.endsWith("Arabic");
  const input = document(field("AUTONUM" + suffix, mode === "expansion limit" ? ["999999999"] : decimal ? ["-", "1"] : ["9", "1"], true), "footer"), saved = encode("previous PDF");
  const scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('"formulaFromCache":true')) {
      reached = true;
      if (decimal)
        assert.ok(decode(bytes).includes('"sequenceValue":0'), "negative decimal display normalized before publication");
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", saved);
    const pending = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/source.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage" || mode === "expansion limit") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode === "storage" ? "conversion failed: storage" : "Roman list number exceeds supported range"), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    if (mode !== "expansion limit") assert.ok(reached, "exercised story AUTONUM retention");
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});

for (const format of ["ROMAN", "roman"])
for (const complex of [false, true])
it(`keeps ${format} story caches signed, decimal and bounded (${complex})`, async () => {
  for (const cache of ["", "-", "--1", "1-", "-9007199254740992", "91.5", "+91", " 91", "0x5b", "9e1", "XCI", "9007199254740993", "999999999"]) {
    const input = document(field(`AUTONUM \\* ${format}`, [cache], complex));
    const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(cache === "999999999" ? "Roman list number exceeds supported range" : "Unsupported DOCX header/footer AUTONUM cache"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.pdf"), saved);
  }
});

// Derived controls follow DefaultNumberingProvider::makeNumberingString's
// nonpositive-value rule; the recorded alphabetic PDFs cover positive caches.
for (const format of ["ALPHABETIC", "alphabetic"]) for (const complex of [false, true])
it(`keeps signed alphabetic story caches and completed fields (${format}, ${complex})`, async () => {
  const story = field(`AUTONUM \\* ${format}`, ["0"], complex) + run("/")
    + field(`AUTONUMLGL \\* ${format}`, ["-", "0", "1"], complex) + run("/")
    + field(`AUTONUMOUT \\* ${format}`, ["1"], complex) + run("/Z");
  const pdf = await convert(document(story));
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("").split("Body").join(""), format === "ALPHABETIC" ? "//A/Z" : "//a/Z");
  for (const cache of ["", "-", "--1", "1-", "-9007199254740992", "91.5", "+91", " 91", "0x5b", "9e1", "CM", "9007199254740993"]) {
    const input = document(field(`AUTONUM \\* ${format}`, [cache], complex));
    const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("Unsupported DOCX header/footer AUTONUM cache"), result.stderr);
    assert.deepEqual([...files], [["/source.docx", input], ["/source.pdf", saved]]);
  }
});
