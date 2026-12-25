import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" ? ["input.docx"] : ["input.docx", "output"]);
    return PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Coordinates are points from the page top.
// The 11pt and no-empty controls also match the original full-page 288 DPI pixels.
for (const route of ["command", "sync"] as const)
for (const [name, baseline] of [
  ["default", 109.1], ["explicit-style", 109.1], ["direct-mark", 109.1], ["equal-default", 109.1],
  ["normal18", 117.05], ["mark18", 117.05], ["normal11", 107.75], ["no-empty", 83.25]
] as const) it(`uses the recorded empty body paragraph font: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-empty-body-font/${name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "After.");
  assert.ok(Math.abs(glyphs[0]!.matrix[4]! - 90.1) < 0.002);
  for (const glyph of glyphs) {
    assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(792 - glyph.baselineY - baseline) < 0.002, `baseline ${792 - glyph.baselineY}, expected ${baseline}`);
  }
});

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const arial = '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>';
const courier = '<w:rFonts w:ascii="Courier New"/><w:sz w:val="36"/><w:b/>';
function document(definitions: string, properties: string, content: string, count = 1) {
  const visible = (text: string) => `<w:p><w:r><w:rPr>${arial}<w:b w:val="0"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body>${visible("Before.")}${`<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`.repeat(count)}${visible("After.")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}>${definitions}</w:styles>`)
  });
}
// Derived controls exercise inheritance and layout; only the fixtures above are
// recorded WASM measurements. A single authored space already uses mark metrics.
const defaults = `<w:docDefaults><w:rPrDefault><w:rPr>${courier}</w:rPr></w:rPrDefault></w:docDefaults>`;
const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${courier}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style>`;
for (const [name, definitions, properties, expected] of [
  ["document default font", defaults, "", courier],
  ["named style chain", styles, '<w:pStyle w:val="Child"/>', courier],
  ["direct mark overrides style and defaults", defaults + styles, `<w:pStyle w:val="Child"/><w:rPr>${arial}<w:b w:val="0"/></w:rPr>`, arial + '<w:b w:val="0"/>']
] as const) for (const [spacing, count] of [["", 1], ['<w:spacing w:before="140" w:after="200" w:line="480"/>', 18], ['<w:spacing w:line="300" w:lineRule="exact"/>', 1]] as const)
it(`preserves ${name}, spacing and pagination (${count}, ${spacing})`, async () => {
  const empty = await convert(document(definitions, properties + spacing, "", count), "command");
  const control = await convert(document(definitions, `<w:rPr>${expected}</w:rPr>${spacing}`, '<w:r><w:t xml:space="preserve"> </w:t></w:r>', count), "command");
  assert.equal(empty.pageCount, control.pageCount);
  if (count > 1) assert.ok(empty.pageCount > 1, "empty line metrics participate in pagination");
  for (let page = 0; page < empty.pageCount; page++) {
    const visible = (pdf: PdfDocument) => pdf.getPage(page).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode !== " ")
      .map(({unicode, matrix, fontSize, fontName}) => ({unicode, matrix, fontSize, fontName}));
    assert.deepEqual(visible(empty), visible(control));
  }
  assert.equal((792 - empty.getPage(0).evaluateDisplayList().glyphs[0]!.baselineY).toFixed(2), "83.25");
});

it("keeps ordinary visible run sizing independent of the paragraph mark", async () => {
  const displays = [];
  for (const mark of [arial, courier]) {
    const pdf = await convert(document("", `<w:rPr>${mark}</w:rPr>`, `<w:r><w:rPr>${arial}</w:rPr><w:t>Visible.</w:t></w:r>`), "command");
    displays.push(pdf.getPage(0).evaluateDisplayList());
  }
  assert.deepEqual(displays[0], displays[1]);
});

for (const mode of ["none", "input limit", "output limit", "cancel layout", "cancel publication"] as const)
it(`keeps empty body layout bounded and atomic on ${mode}`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-empty-body-font/mark18.docx", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel empty body layout");
  const saved = new TextEncoder().encode("existing PDF"), scratch = new Set<unknown>();
  let reached = false, opened = 0;
  const font = RetainedOfficeBlocks.prototype.paragraphFont;
  t.mock.method(RetainedOfficeBlocks.prototype, "paragraphFont", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof font>) {
    const result = await font.apply(this, args);
    if (args[1] === 0 && result.size === 18) {
      reached = true;
      if (mode === "cancel layout") controller.abort(failure);
    }
    return result;
  });
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, offset: number, length: number) {
    assert.ok(length <= 16384, `bounded read: ${length}`);
    return read.call(this, offset, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, offset: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `bounded write: ${bytes.length}`);
    await this.prepare();
    return write.call(this, offset, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel publication") controller.abort(failure);
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", saved);
    const limits = mode === "input limit" ? {maxInputBytes: 1} : mode === "output limit" ? {maxOutputBytes: 100} : {};
    const pending = createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (mode === "none") assert.equal((await pending).exitCode, 0);
    else await assert.rejects(async () => pending, error => mode.startsWith("cancel") ? error === failure : error instanceof RangeError);
    if (mode !== "input limit") { assert.ok(reached, "resolved empty paragraph font during layout"); assert.ok(opened > 0, "caller-owned spill storage used"); }
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    if (mode !== "none") assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
