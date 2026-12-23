import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import references from "./fixtures/docx-table-word-spacing/wasm.json" with {type: "json"};

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded @matbee/libreoffice-converter 2.7.2 createConverter output,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with its bundled fonts.
// Compare visible glyphs: PDF extraction may infer extra spaces in wide gaps.
for (const sample of references) it(`matches WASM cell word spacing: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-word-spacing/${sample.name}.docx`, import.meta.url)));
  const glyphs = (await convert(input)).glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.lines.map(l => l.text).join(""));
  let offset = 0;
  for (const line of sample.lines) for (const expectedX of line.x) {
    const glyph = glyphs[offset++]!;
    assert.ok(Math.abs(glyph.matrix[4] - expectedX) < 0.001, `glyph ${offset}: x=${glyph.matrix[4]}, expected ${expectedX}`);
    assert.ok(Math.abs(792 - glyph.baselineY - line.y) < 0.001);
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName, sample.name.includes("Arial") ? "LiberationSans" : sample.name.includes("Courier") ? "LiberationMono" : "LiberationSerif");
    assert.deepEqual(glyph.color, {r: 0x34 / 255, g: 0x66 / 255, b: 0xa3 / 255});
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
function document({alignment = "both", inherited = false, suppressBreak = false, styled = false, padding = 0} = {}) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string, color = "3466A3") => `<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/><w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Before")}</w:p><w:tbl><w:tblPr><w:tblStyle w:val="Table"/><w:tblLayout w:type="fixed"/><w:tblCellMar>${["top", "bottom", "left", "right"].map(edge => `<w:${edge} w:w="${padding}" w:type="dxa"/>`).join("")}</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3840"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr>${inherited ? "" : `<w:jc w:val="${alignment}"/>`}</w:pPr>${styled ? run("aa aa ") + run("aa aa aa aa", "FF0000") : run("aa aa aa aa aa aa")}<w:r><w:br/></w:r>${run("Tail")}</w:p></w:tc></w:tr></w:tbl><w:p>${run("After")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="table" w:styleId="Table"><w:pPr><w:jc w:val="both"/></w:pPr></w:style></w:styles>`),
    "word/settings.xml": encode(`<w:settings ${ns}><w:compat>${suppressBreak ? "<w:doNotExpandShiftReturn/>" : ""}</w:compat></w:settings>`)
  });
}

it("honors the compatibility setting that disables manual-break expansion", async () => {
  assert.deepEqual(await convert(document({suppressBreak: true})), await convert(document({alignment: "left"})));
});

it("retains table-style inheritance, direct overrides, padding and surrounding content", async () => {
  const direct = await convert(document({padding: 120}));
  assert.deepEqual(await convert(document({inherited: true, padding: 120})), direct);
  const left = await convert(document({alignment: "left", padding: 120}));
  const visible = (display: typeof left) => display.glyphs.filter(g => g.unicode.trim()).map(({textShow: _textShow, ...glyph}) => glyph);
  assert.deepEqual(visible(direct).slice(0, 6), visible(left).slice(0, 6));
  assert.deepEqual(visible(direct).slice(-9), visible(left).slice(-9));
  assert.ok(visible(direct)[17]!.matrix[4] > visible(left)[17]!.matrix[4] + 50);
});

it("keeps real color portions stretched without losing the final line", async () => {
  const glyphs = (await convert(document({styled: true}))).glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeaaaaaaaaaaaaTailAfter");
  assert.deepEqual(glyphs[10]!.color, {r: 1, g: 0, b: 0});
  assert.ok(glyphs[17]!.matrix[4] > 250, "second formatting portion keeps the preceding space expansion");
  assert.ok(glyphs[18]!.matrix[4] < 80, "final Tail line stays left aligned");
});

for (const failure of ["none", "output limit", "cancel publication"] as const)
it(`keeps stretched cell output bounded and atomic on ${failure}`, async t => {
  const input = document(), previous = encode("previous PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); return write.call(this, position, bytes);
  });
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 10} : {}}).execute({
      fs, command: "soffice", cwd: "/", env: {}, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "none") assert.equal((await operation).exitCode, 0);
    else await assert.rejects(async () => operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.ok(largestRead <= 16384 && largestWrite <= 16384, `${largestRead} read, ${largestWrite} written`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
