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
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import references from "./fixtures/docx-cell-autonum/wasm.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Direct PDF formats authored 91/92/93 without advancing AutoNr. Writer's
// SwFieldPortion::GetTextSize/Paint uses completed integral layout widths at
// field boundaries; embedded glyph advances stay unchanged within a portion.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1 is explanatory source,
// not exact-build attestation. Full-page RGBA hashes and glyph origins are
// extracted from recorded WASM PDFs with the pinned pdf-ast; no live oracle.
for (const reference of references) it(`matches recorded table AUTONUM pixels and glyphs: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-cell-autonum/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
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
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, reference.pages.length);
    for (const [index, expected] of reference.pages.entries()) {
      const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
      for (const [at, glyph] of glyphs.entries()) {
        const [x, y] = expected.origins[at]!;
        assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.00005, `glyph ${at}: x=${glyph.matrix[4]}, expected ${x}`);
        assert.ok(Math.abs(page.height - glyph.baselineY - y!) < 0.00005, "unchanged baseline");
        assert.equal(glyph.fontName, "LiberationSans");
        assert.equal(glyph.fontSize, 12);
      }
      for (const [scale, hash] of [[2, expected.pixels144DpiSHA256], [4, expected.pixels288DpiSHA256]] as const)
        assert.equal(createHash("sha256").update(decodePngImage(page.renderToPng({scale})).data).digest("hex"), hash, `page ${index + 1}, ${scale * 72} DPI`);
    }
  } finally {await fs.destroy();}
});

for (const reference of references) it(`preserves editable automatic-number table fields: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-cell-autonum/${reference.name}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const numbering = reference.name.endsWith("ROMAN") ? "I" : "1";
  for (const format of ["odt", "rtf", "txt"]) {
    const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    const output = files.get(`/source.${format}`)!;
    if (format === "odt") {
      const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
      assert.equal(nodes.filter(node => node.name === "table:table-row").length, 3);
      assert.deepEqual(nodes.filter(node => node.name === "text:sequence").map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format"), node.content.map(part => part.kind === "text" ? part.text : "").join("")]),
        [91, 92, 93].map(value => ["AutoNr", `ooow:${value}`, numbering, ""]));
    } else if (format === "rtf") {
      const rtf = decode(output);
      assert.deepEqual(rtf.split("\\fldinst ").slice(1).map(part => part.split("}")[0]!.trim()),
        [91, 92, 93].map(() => `SEQ AutoNr \\\\* ${numbering === "I" ? "ROMAN" : "ARABIC"}`));
      assert.equal(rtf.split("\\row").length - 1, 3);
      assert.equal(rtf.split("\\fldrslt").length - 1, 3);
      const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
      let step = parser.next(), text = "";
      while (!step.done) {
        const event = step.value;
        let value: number | undefined;
        if (event.kind === "read") value = output[event.position];
        else if (event.kind === "group-write") groups.set(event.index, event.value);
        else if (event.kind === "group-read") value = groups.get(event.index);
        else if (event.kind === "color-write") colors.set(event.index, event.value);
        else if (event.kind === "color-read") value = colors.get(event.index);
        else if (event.kind === "text") text += event.value;
        step = parser.next(value);
      }
      assert.equal(text, "Decision:  End.Decision:  End.Decision:  End.Body page two.\n", "blank live-export results");
    } else assert.equal(decode(output), "Decision:  End.\nDecision:  End.\nDecision:  End.\nBody page two.\n");
  }
});

it("keeps automatic-number field and following-text origins across retained text chunks", async t => {
  const reference = references.find(reference => reference.name === "complex-ROMAN")!;
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-cell-autonum/${reference.name}.docx`, import.meta.url)));
  let chunks = 0;
  const table = RetainedOfficeBlocks.prototype.table;
  t.mock.method(RetainedOfficeBlocks.prototype, "table", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof table>) {
    const result = await table.apply(this, args);
    if (!result?.paragraphs) return result;
    const paragraphs = result.paragraphs.bind(result);
    return {...result, async *paragraphs(...args: Parameters<typeof paragraphs>) {
      for await (const paragraph of paragraphs(...args)) yield {...paragraph, text: (async function* () {
        for await (const bytes of paragraph.text) for (let offset = 0; offset < bytes.length; offset++) {
          chunks++;
          yield bytes.subarray(offset, offset + 1);
        }
      })()};
    }};
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(files.get("/source.pdf")!).getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), reference.pages[0]!.text);
  const text = reference.pages[0]!.text;
  for (let start = text.indexOf("XCI"); start >= 0; start = text.indexOf("XCI", start + 1)) {
    for (const index of [start, text.indexOf(" End.", start)]) {
      const glyph = glyphs[index]!, [x, y] = reference.pages[0]!.origins[index]!;
      assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.00005, `boundary ${index}: x=${glyph.matrix[4]}, expected ${x}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - y!) < 0.00005);
    }
  }
  assert.ok(chunks > 40);
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`bounds table AUTONUM retention and preserves atomic output: ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-cell-autonum/complex-ROMAN.docx", import.meta.url)));
  const saved = new TextEncoder().encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('"formulaFromCache":true')) {
      reached = true;
      if (mode === "storage failure") throw failure;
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", saved);
    const pending = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/source.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("storage failure"), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached, "exercised automatic-number field retention");
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
