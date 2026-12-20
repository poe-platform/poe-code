import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeFileCli, runSofficeCli} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import references from "./fixtures/docx-cell-sequence/wasm.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// The same field paragraphs outside tables and literal-table controls are exact.
// SwFieldPortion::GetTextSize/Paint and Writer's integral portion widths at
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1 explain the boundary rounding;
// that source is explanatory, not an exact-build attestation. No live oracle.
for (const reference of references) it(`keeps recorded field and literal portion origins: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-cell-sequence/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, reference.pages.length);
    for (const [index, recorded] of reference.pages.entries()) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), recorded.text);
      for (const [index, glyph] of glyphs.entries()) {
        const [x, y] = recorded.origins[index]!;
        assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.00005, `${index} ${glyph.unicode}: x=${glyph.matrix[4]}, expected ${x}`);
        assert.ok(Math.abs(page.height - glyph.baselineY - y!) < 0.00005, "unchanged baseline");
        assert.equal(glyph.fontName, "LiberationSans");
      }
    }
  } finally {await fs.destroy();}
});

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;

for (const name of ["simple-fields", "complex-fields"]) it(`preserves editable table fields and authored caches: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-cell-sequence/${name}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  for (const format of ["odt", "rtf", "txt"]) {
    const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    const output = files.get(`/source.${format}`)!;
    if (format === "odt") {
      const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
      assert.equal(nodes.filter(node => node.name === "table:table-row").length, 3);
      assert.deepEqual(nodes.filter(node => node.name === "text:sequence").map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format"), node.content.map(part => part.kind === "text" ? part.text : "").join("")]),
        [["Figure", "ooow:Figure+1", "1", "77"], ["Table", "ooow:Table+1", "1", "88"], ["Figure", "ooow:Figure+1", "1", "99"]]);
    } else if (format === "rtf") {
      const rtf = decode(output);
      assert.deepEqual(rtf.split("\\fldinst ").slice(1).map(part => part.split("}")[0]), ["Figure", "Table", "Figure"].map(sequence => `SEQ ${sequence} \\\\* ARABIC`));
      for (const cache of ["77", "88", "99"]) assert.ok(rtf.includes(cache));
      assert.equal(rtf.split("\\row").length - 1, 3);
    } else assert.equal(decode(output), "Caption 1: 77 End.\nCaption 2: 88 End.\nCaption 3: 99 End.\nBody page two.\n");
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"]) it(`keeps table-field output atomic and releases scratch: ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-cell-sequence/complex-fields.docx", import.meta.url)));
  const saved = new TextEncoder().encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('"name":"sequence"')) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.pdf", saved);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});

it("keeps field boundaries independent of retained text chunk sizes", async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-cell-sequence/simple-fields.docx", import.meta.url)));
  let chunks = 0;
  {
    const table = RetainedOfficeBlocks.prototype.table;
    t.mock.method(RetainedOfficeBlocks.prototype, "table", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof table>) {
      const result = await table.apply(this, args);
      if (!result?.paragraphs) return result;
      const paragraphs = result.paragraphs.bind(result);
      return {...result, async *paragraphs(...args: Parameters<typeof paragraphs>) {
        for await (const paragraph of paragraphs(...args)) yield {...paragraph, text: (async function* () {
          for await (const bytes of paragraph.text) for (let offset = 0; offset < bytes.length; offset += 2) {
            chunks++;
            yield bytes.subarray(offset, offset + 2);
          }
        })()};
      }};
    });
  }
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  for (const row of [0, 1, 2]) {
    assert.ok(Math.abs(glyphs[row * 17 + 11]!.matrix[4] - 148.15) < 0.00005);
    assert.ok(Math.abs(glyphs[row * 17 + 12]!.matrix[4] - 154.8) < 0.00005);
  }
  assert.ok(chunks > 20);
  assert.deepEqual(files.get("/source.docx"), input);
});
