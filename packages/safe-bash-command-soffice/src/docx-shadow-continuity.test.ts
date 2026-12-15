import assert from "node:assert/strict";
import {it} from "node:test";
import {parseContentOperators, PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function input(text: string, scale: number, boldItalic: boolean, shadow: boolean) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/><w:w w:val="${scale}"/>${boldItalic ? '<w:b/><w:i/>' : ''}${shadow ? '<w:shadow/>' : ''}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`)});
}

type Route = "command" | "file" | "async" | "sync";
async function convert(source: Uint8Array, route: Route) {
  const original = source.slice(), files = new Map([["/input.docx", source]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

// LibreOffice WASM converter 2.7.2 paints one continuous shadow, including the
// ordinary space. Restarting Tm at the second word changes raster edges at 600 DPI.
for (const route of ["async", "sync", "command", "file"] as const)
for (const boldItalic of [false, true]) for (const scale of [50, 100, 150]) for (const text of ["MixAb12", "Mix Ab12"])
if (route === "async" || route === "sync" || boldItalic && scale === 100 && text.includes(" "))
it(`keeps shadow paint continuous: ${text}, scale=${scale}, boldItalic=${boldItalic} (${route})`, async () => {
  const plain = (await convert(input(text, scale, boldItalic, false), route)).getPage(0);
  const page = (await convert(input(text, scale, boldItalic, true), route)).getPage(0);
  const paint = page.evaluateDisplayList(), control = plain.evaluateDisplayList();
  assert.equal(page.extractText(), plain.extractText(), "one semantic text copy");
  const geometry = (glyphs: typeof paint.glyphs) => glyphs.map(g => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName, color: g.color}));
  assert.deepEqual(geometry(paint.glyphs.filter(g => g.actualText !== "")), geometry(control.glyphs), "foreground geometry stays unchanged");
  const shadows = paint.glyphs.filter(g => g.actualText === "");
  assert.equal(shadows.map(g => g.unicode).join(""), text, "ordinary gaps stay inside the shadow text show");
  let artifact = false, shows = 0, matrices = 0;
  for (const op of parseContentOperators(page.getRawContentStream())) {
    if (op.operator === "BDC" && op.operands[0]?.kind === "name" && op.operands[0].decoded === "Artifact") artifact = true;
    if (op.operator === "EMC") artifact = false;
    if (artifact && (op.operator === "Tj" || op.operator === "TJ")) shows++;
    if (artifact && op.operator === "Tm") {
      matrices++;
      assert.equal(op.operands[0]?.kind === "number" ? op.operands[0].value : undefined, scale / 100, "scale belongs to the text matrix");
    }
  }
  assert.equal(shows, 1, "one same-font shadow text show");
  assert.equal(matrices, 1, "one shadow origin");
});

it("keeps a shadow text show open across source chunks with bounded storage", async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function* (this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.apply(this, args))
      for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
  });
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length);
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    return write.call(this, position, bytes);
  });
  const page = (await convert(input("Mix Ab12 Mix Ab12", 150, false, true), "command")).getPage(0);
  const shadows = page.evaluateDisplayList().glyphs.filter(g => g.actualText === "");
  assert.equal(shadows.map(g => g.unicode).join(""), "Mix Ab12 Mix Ab12");
  const content = new TextDecoder().decode(page.getRawContentStream());
  const artifact = content.slice(content.indexOf("/Artifact"), content.indexOf("EMC"));
  assert.equal([...parseContentOperators(new TextEncoder().encode(artifact))].filter(op => op.operator === "Tj").length, 1);
  assert.ok(largestRead <= 16384, `read ${largestRead}`);
  assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
});

for (const route of ["async", "sync"] as const)
it(`ends continuous shadows at font, style, and line boundaries (${route})`, async () => {
  const source = (shadow: boolean) => input(
    `Mix Ab12</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:kern w:val="0"/><w:color w:val="FF0000"/>${shadow ? '<w:shadow/>' : ''}</w:rPr><w:t>Next Word</w:t><w:br/><w:t>Last Line`,
    100, false, shadow);
  const page = (await convert(source(true), route)).getPage(0);
  const control = (await convert(source(false), route)).getPage(0);
  assert.equal(page.extractText(), control.extractText());
  const paint = page.evaluateDisplayList(), plain = control.evaluateDisplayList();
  const geometry = (glyphs: typeof paint.glyphs) => glyphs.map(g => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName, color: g.color}));
  assert.deepEqual(geometry(paint.glyphs.filter(g => g.actualText !== "")), geometry(plain.glyphs));
  const shadows = paint.glyphs.filter(g => g.actualText === "");
  assert.equal(shadows.map(g => g.unicode).join(""), "Mix Ab12Next WordLast Line");
  assert.equal(new Set(shadows.map(g => g.fontName)).size, 2);
  assert.equal(new Set(shadows.map(g => g.baselineY)).size, 2);
  assert.deepEqual(shadows[0]!.color, {r: 192 / 255, g: 192 / 255, b: 192 / 255});
  assert.deepEqual(shadows.at(-1)!.color, {r: 0, g: 0, b: 0});
});
