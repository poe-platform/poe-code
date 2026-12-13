import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const pixels = new Uint8Array(80 * 40 * 4);
for (let index = 0; index < pixels.length; index += 4) pixels.set(index % 320 < 160 ? [255, 0, 0, 255] : [0, 0, 255, 255], index);
const media = encodePng({width: 80, height: 40, data: pixels.slice()});
function document(properties: string, widths = [48], styles = "", mixed = false, anchor = false, columns = 1, breaks = 0) {
  const drawings = widths.map(width => `<w:r><w:drawing>${anchor ? '<wp:anchor simplePos="0" behindDoc="0"><wp:positionH relativeFrom="page"><wp:posOffset>1524000</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>914400</wp:posOffset></wp:positionV><wp:wrapNone/>' : '<wp:inline distL="0" distR="0">'}<wp:extent cx="${width * 12700}" cy="304800"/><a:graphic><a:graphicData><a:blip r:embed="image"/></a:graphicData></a:graphic>${anchor ? '</wp:anchor>' : '</wp:inline>'}</w:drawing></w:r>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w" xmlns:wp="wp" xmlns:a="a" xmlns:r="r"><w:body>${"<w:p><w:r><w:br w:type=\"column\"/></w:r></w:p>".repeat(breaks)}<w:p><w:pPr>${properties}</w:pPr>${mixed ? '<w:r><w:t xml:space="preserve">A </w:t></w:r>' : ''}${drawings}${mixed ? '<w:r><w:t xml:space="preserve"> B</w:t></w:r>' : ''}</w:p><w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/><w:cols w:num="${columns}" w:space="720"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="w">${styles}</w:styles>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": media
  });
}
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
type Mode = "sync" | "async" | "file" | "command";
async function convert(mode: Mode, input: Uint8Array) {
  const original = input.slice(), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    let stderr = "";
    const stdout = {async write() {}}, errors = {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr: errors})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr: errors});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "sync" || mode === "async" ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" || mode === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    for (const image of display.images) {
      assert.deepEqual(image.decodedRgba, pixels);
      assert.equal(image.matrix[3], 24);
    }
    return {page, ...display};
  } finally {await fs.destroy();}
}
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.06, `${actual} vs ${expected}`);

// Recorded LibreOffice WASM 2.7.2: on a 612pt page with 90pt margins,
// 48/96pt image-only lines start at 282/258pt (center), 474.05/426.05pt
// (right), or 90pt (left). Image top is 71.95pt; pixels remain 80x40.
// Run the layout matrix once for each renderer; wrappers share retained PDF.
for (const mode of ["sync", "command"] as const) {
  for (const width of [48, 96]) for (const alignment of ["left", "center", "right"] as const)
    it(`aligns ${width}pt image-only paragraphs ${alignment} (${mode})`, async () => {
      const {images, glyphs, page} = await convert(mode, document(`<w:jc w:val="${alignment}"/>`, [width]));
      assert.equal(images.length, 1);
      close(images[0]!.matrix[4]!, alignment === "left" ? 90 : alignment === "center" ? (612 - width) / 2 : 522.05 - width);
      close(page.height - images[0]!.matrix[5]! - 24, mode === "sync" ? 83 : 71.95);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "After");
    });
  for (const alignment of ["center", "right"] as const) {
    it(`aligns adjacent and wrapped pictures as whole ${alignment} lines (${mode})`, async () => {
      const {images, glyphs} = await convert(mode, document(`<w:jc w:val="${alignment}"/>`, [48, 96, 300]));
      const start = alignment === "center" ? 234 : 378;
      assert.equal(images.length, 3);
      close(images[0]!.matrix[4]!, start); close(images[1]!.matrix[4]!, start + 48);
      close(images[2]!.matrix[4]!, alignment === "center" ? 156 : 222);
      close(images[0]!.matrix[5]!, images[1]!.matrix[5]!);
      close(images[0]!.matrix[5]! - images[2]!.matrix[5]!, 24);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "After");
    });
    it(`inherits ${alignment} alignment and honors a direct left override (${mode})`, async () => {
      const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:jc w:val="${alignment}"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
      for (const override of [false, true]) {
        const {images} = await convert(mode, document(`<w:pStyle w:val="Child"/>${override ? '<w:jc w:val="left"/>' : ''}`, [48], styles));
        close(images[0]!.matrix[4]!, override ? 90 : alignment === "center" ? 282 : 474.05);
      }
    });
    it(`preserves mixed text and page-positioned images with ${alignment} alignment (${mode})`, async () => {
      const properties = `<w:jc w:val="${alignment}"/>`;
      const mixed = await convert(mode, document(properties, [48], "", true));
      assert.equal(mixed.glyphs.map(glyph => glyph.unicode).join(""), "A  BAfter");
      close(mixed.images[0]!.matrix[4]!, alignment === "center" ? 282 : 463.605);
      const anchored = await convert(mode, document(properties, [48], "", false, true));
      close(anchored.images[0]!.matrix[4]!, 120);
    });
  }
}
for (const mode of ["async", "file"] as const) it(`exposes image-only alignment through ${mode}`, async () => {
  const {images} = await convert(mode, document('<w:jc w:val="right"/>'));
  close(images[0]!.matrix[4]!, 474.05);
});

for (const failure of ["cancel", "budget"] as const) it(`preserves existing output and cleans up on ${failure}`, async () => {
  const input = document('<w:jc w:val="center"/>', [48, 96], "", false, false, 2), sentinel = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancelled");
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", sentinel);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && failure === "cancel") return async (...parameters: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(cancelled); return target.publish!(...parameters);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(args, {filesystem, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "budget" ? error instanceof RangeError : error === cancelled);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), sentinel);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally {await fs.destroy();}
});

for (const mode of ["sync", "command"] as const)
  for (const columns of [1, 2, 3]) for (const alignment of ["left", "center", "right"] as const)
    for (const mixed of [false, true]) it(`retains ${alignment} ${mixed ? "mixed" : "image-only"} pictures in ${columns} columns (${mode})`, async () => {
      const {images, glyphs} = await convert(mode, document(`<w:jc w:val="${alignment}"/>`, [48], "", mixed, false, columns));
      const width = (432 - (columns - 1) * 36) / columns;
      assert.equal(images.length, 1);
      close(images[0]!.matrix[4]!, alignment === "left" ? 90 + (mixed ? 10.445 : 0) : alignment === "center" ? 90 + (width - 48) / 2 : 90 + width - 48 - (mixed ? 10.395 : 0));
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), mixed ? "A  BAfter" : "After");
      assert.ok(glyphs.at(-1)!.baselineY < images[0]!.matrix[5]!);
    });
for (const mode of ["sync", "async", "file", "command"] as const)
  for (const mixed of [false, true]) it(`positions pictures in the current column (${mode}, mixed=${mixed})`, async () => {
    const {images, glyphs} = await convert(mode, document('<w:jc w:val="center"/>', [48], "", mixed, false, 3, 1));
    close(images[0]!.matrix[4]!, 282);
    assert.ok(glyphs.at(-1)!.matrix[4]! >= 246);
  });

for (const mode of ["sync", "file"] as const) for (const shape of ["anchor", "shape", "empty"] as const)
  it(`rejects unsupported column picture ${shape} atomically (${mode})`, async () => {
    const parts = readZipArchiveEntries(document('<w:jc w:val="left"/>', [48], "", false, shape === "anchor", 3));
    let xml = new TextDecoder().decode(parts.get("word/document.xml"));
    if (shape === "shape") xml = xml.replace("<a:graphicData>", "<a:graphicData><a:sp/>");
    if (shape === "empty") xml = xml.slice(0, xml.indexOf("<w:drawing>")) + "<w:drawing/>" + xml.slice(xml.indexOf("</w:drawing>") + 12);
    parts.set("word/document.xml", encode(xml));
    const input = createStoredZipArchive(Object.fromEntries(parts)), sentinel = Uint8Array.of(1, 2, 3);
    const files = new Map([["/doc.docx", input], ["/doc.pdf", sentinel]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", sentinel);
      const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 1);
      assert.deepEqual(files.get("/doc.docx"), input);
      assert.deepEqual(files.get("/doc.pdf"), sentinel);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), sentinel);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    } finally {await fs.destroy();}
  });
