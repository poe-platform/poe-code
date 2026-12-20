import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import references from "./fixtures/docx-autonum-nonpositive/expected.json" with {type: "json"};
import arabicReferences from "./fixtures/docx-autonum-nonpositive/negative-arabic.json" with {type: "json"};
import alphabeticReferences from "./fixtures/docx-autonum-nonpositive/alphabetic.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function rtfText(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  let step = parser.next(), text = "";
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") text += event.value;
    step = parser.next(value);
  }
  return text;
}

// Actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Direct PDF leaves authored Roman/alphabetic caches 0/-1 blank and formats 1 as I/i/A/a.
// Bare/default and explicit Arabic caches -1/-12/-99 display 0/0/0.
// Editable ODT formulas retain their signs; RTF results and TXT values are empty.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl.cxx:6698 handleAutoNum attaches the sequence master;
// expfld.cxx:894 SetValue formats the number; defaultnumberingprovider.cxx:697
// rejects nonpositive formatted values. This is not exact-build attestation.
// Expectations come from recorded exports, never a live oracle.
for (const reference of [...references, ...arabicReferences, ...alphabeticReferences]) for (const format of ["pdf", "odt", "rtf", "txt"])
it(`matches recorded nonpositive body AUTONUM: ${reference.name} (${format})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-autonum-nonpositive/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const output = await readFuseFile(fs, `/output/source.${format}`);
    if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, reference.pages.length);
      for (const [index, expected] of reference.pages.entries()) {
        const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
        assert.equal(page.width, 612); assert.equal(page.height, 792);
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
        if ("pixels144DpiSHA256" in expected && "pixels288DpiSHA256" in expected)
          for (const [scale, hash] of [[2, expected.pixels144DpiSHA256], [4, expected.pixels288DpiSHA256]] as const)
            assert.equal(createHash("sha256").update(decodePngImage(page.renderToPng({scale})).data).digest("hex"), hash, `page ${index + 1}, ${scale * 72} DPI`);
        for (const [at, glyph] of glyphs.entries()) {
          const [x, y] = expected.origins[at]!;
          assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.0002, `glyph ${at}: x=${glyph.matrix[4]}, expected ${x}`);
          assert.ok(Math.abs(page.height - glyph.baselineY - y!) < 0.0002, "unchanged baseline");
          assert.equal(glyph.fontName, "LiberationSans");
          assert.equal(glyph.fontSize, 12);
          if ("advances" in expected && Array.isArray(expected.advances)) assert.ok(Math.abs(glyph.advanceWidth - expected.advances[at]!) < 0.0002, "recorded glyph width");
        }
      }
    } else if (format === "odt") {
      const entries = readZipArchiveEntries(output);
      const fields = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))]
        .filter(node => node.name === "text:sequence")
        .map(node => [...["text:name", "text:formula", "style:num-format"].map(name => node.attributes.find(attribute => attribute.name === name)?.value ?? null),
          node.content.filter(part => part.kind === "text").map(part => part.text).join("")]);
      assert.deepEqual(fields, reference.fields);
    } else if (format === "rtf") {
      const fields = decode(output).split("\\fldinst ").slice(1);
      assert.deepEqual(fields.map(field => field.split("}")[0]!.trim()), reference.instructions);
      assert.equal(rtfText(output), reference.txt, "empty editable results");
    } else assert.equal(decode(output), reference.txt);
  } finally {await fs.destroy();}
});

const properties = '<w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/><w:b/><w:color w:val="663399"/><w:spacing w:val="12"/></w:rPr>';
const run = (value: string) => `<w:r>${properties}<w:t xml:space="preserve">${value}</w:t></w:r>`;
function field(cache: string[], complex: boolean, format: string) {
  const instruction = "AUTONUM" + (format ? ` \\* ${format}` : "");
  return complex
    ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache.map(run).join("")}<w:r>${properties}<w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${cache.map(run).join("")}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
async function convert(body: string) {
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList().glyphs;
}

// Derived controls exercise split signs, blank portions, and bounded reads.
for (const format of ["ROMAN", "roman", "ALPHABETIC", "alphabetic"]) for (const complex of [false, true])
it(`keeps blank formatted fields and neighboring formatting across split caches (${format}, ${complex})`, async () => {
  const whole = await convert(run("L[ ") + field(["0"], complex, format) + field(["-1"], complex, format) + run(" ]R ") + field(["1"], complex, format) + run(" End"));
  const split = await convert(run("L[ ") + field(["0".repeat(16385)], complex, format) + field(["-", "0", "1"], complex, format) + run(" ]R ") + field(["0", "1"], complex, format) + run(" End"));
  assert.equal(split.map(glyph => glyph.unicode).join(""), `L[  ]R ${{ROMAN: "I", roman: "i", ALPHABETIC: "A", alphabetic: "a"}[format]} End`);
  for (const [index, glyph] of split.entries()) {
    assert.deepEqual(glyph.matrix, whole[index]!.matrix);
    assert.equal(glyph.fontName, "LiberationSans-Bold");
    assert.equal(glyph.fontSize, 10);
    assert.deepEqual(glyph.color, {r: 0.4, g: 0.2, b: 0.6});
  }
  const invalid = await convert(["-", "--1", "1-", "-stale", "9007199254740992"].map(cache => field([cache], complex, format)).join(run("/")));
  assert.equal(invalid.map(glyph => glyph.unicode).join(""), "-/--1/1-/-stale/9007199254740992");
});

for (const format of ["ROMAN", "ALPHABETIC", "", "Arabic"])
for (const mode of ["storage", "cancel retention", "cancel publication", "output limit"] as const)
it(`bounds nonpositive cache retention and preserves atomic output (${format || "bare"}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field(["-", "0".repeat(16385), "1"], true, format) + run("Z")), saved = encode("previous PDF");
  const scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('"documentField":{"name":"sequence"')) {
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
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached, "exercised nonpositive field retention");
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

for (const format of ["", "Arabic"]) for (const complex of [false, true])
it(`normalizes split negative decimal caches without evaluating counters (${format || "bare"}, ${complex})`, async () => {
  const whole = await convert(run("L[ ") + field(["0"], complex, format) + run(" ]R ") + field(["91"], complex, format) + run(" End"));
  const split = await convert(run("L[ ") + field(["-", "0".repeat(16385), "12"], complex, format) + run(" ]R ") + field(["9", "1"], complex, format) + run(" End"));
  assert.equal(split.map(glyph => glyph.unicode).join(""), "L[ 0 ]R 91 End");
  for (const [index, glyph] of split.entries()) {
    assert.deepEqual(glyph.matrix, whole[index]!.matrix);
    assert.equal(glyph.fontName, "LiberationSans-Bold");
    assert.equal(glyph.fontSize, 10);
    assert.deepEqual(glyph.color, {r: 0.4, g: 0.2, b: 0.6});
  }
  const mixed = await convert(field(["-1"], complex, format) + run("/")
    + `<w:fldSimple w:instr="SEQ AutoNr">${run("stale")}</w:fldSimple>` + run("/") + field(["-99"], complex, format));
  assert.equal(mixed.map(glyph => glyph.unicode).join(""), "0/1/0");
  const caches = ["-", "--1", "1-", "-stale", "", "00091", "9007199254740993", "-9007199254740993"];
  const unchanged = await convert(caches.map(cache => field([cache], complex, format)).join(run("/")));
  assert.equal(unchanged.map(glyph => glyph.unicode).join(""), caches.join("/"));
});
