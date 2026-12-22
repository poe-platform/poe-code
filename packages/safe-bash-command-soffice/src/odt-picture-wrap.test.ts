import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-picture-wrap/reference.json" with {type: "json"};

async function convert(input: Uint8Array) {
  const backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) { assert.ok(args[3] <= 16384); return backing.read(...args); },
    async write(...args: Parameters<NonNullable<typeof backing.write>>) { assert.ok(args[3].length <= 16384); return backing.write!(...args); }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(backing, "/output/input.pdf"));
  } finally { await backing.destroy(); }
}

function lines(display: PdfDisplayList) {
  const result = new Map<number, string>();
  for (const glyph of display.glyphs) result.set(glyph.baselineY, (result.get(glyph.baselineY) ?? "") + glyph.unicode);
  return [...result.values()].map(line => line.trim());
}

for (const expected of reference.cases) it(`applies recorded PDF top-and-bottom wrapping (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-wrap/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const kind = expected.file.includes("jpeg") ? "jpeg" : "png";
  const controlInput = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-layer/odt-picture-wrap-${kind}-through-front.odt`, import.meta.url)));
  const control = (await convert(controlInput)).getPage(0).evaluateDisplayList();
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), actual = page.evaluateDisplayList();
  assert.deepEqual(lines(actual), expected.lines, "all labels retain their word grouping and paragraph order");
  assert.equal(actual.glyphs.length, control.glyphs.length);
  for (const [index, glyph] of actual.glyphs.entries()) {
    const original = control.glyphs[index]!;
    assert.equal(glyph.unicode, original.unicode);
    assert.equal(glyph.matrix[4], original.matrix[4]);
    assert.ok(Math.abs(glyph.baselineY - original.baselineY + expected.shift) < 0.001,
      `expected every line, including the following paragraph, to move down ${expected.shift}pt`);
  }
  assert.deepEqual(actual.images.map(image => image.matrix), control.images.map(image => image.matrix));
  assert.equal(actual.images.length, 1);
  const image = actual.images[0]!, recorded = expected.images[0]!;
  const bounds = [image.matrix[4], page.height - image.matrix[5] - image.matrix[3], image.matrix[4] + image.matrix[0], page.height - image.matrix[5]];
  for (const [i, value] of recorded.bbox.entries()) assert.ok(Math.abs(bounds[i]! - value) < 0.06);
  assert.deepEqual(image.decodedRgba, control.images[0]!.decodedRgba);
  if (kind === "png") assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, i) => i % 4 !== 3)).digest("hex"), recorded.pixelsSHA256);
  else {
    const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
    const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
      if (value.kind !== "stream") return false;
      const filter = dictGet(value.dict, "Filter");
      return filter?.kind === "name" && filter.decoded === "DCTDecode";
    });
    assert.ok(stream?.kind === "stream");
    assert.deepEqual(stream.rawBytes, media);
  }
});

function document(pictures: string, styles = "", before = false) {
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:fo="fo"';
  return createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office ${ns}>
      <style:default-style style:family="graphic"><style:graphic-properties style:wrap="none"/></style:default-style>
      <style:style style:name="Base" style:family="graphic"><style:graphic-properties fo:margin="6pt"/></style:style>
      <style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-top="36pt" fo:margin-bottom="36pt" fo:margin-left="54pt" fo:margin-right="54pt"/></style:page-layout>
      <style:master-page style:name="Standard" style:page-layout-name="Page"/></office>`),
    "content.xml": new TextEncoder().encode(`<office ${ns}>
      <style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="100%"/><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:style>
      ${styles}<text:p text:style-name="P">${before ? pictures : ""}Alpha${before ? "" : pictures}</text:p><text:p text:style-name="P">Following</text:p></office>`),
    "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
  });
}

function picture(y = 48, height = 72, x = 216, page = 1) {
  return `<draw:frame draw:style-name="Picture" text:anchor-type="page"${page ? ` text:anchor-page-number="${page}"` : ""} svg:x="${x}pt" svg:y="${y}pt" svg:width="72pt" svg:height="${height}pt"><draw:image xlink:href="image.png"/></draw:frame>`;
}

it("resolves wrapping styles, source order and overlapping bands without moving nonintersecting text", async () => {
  const control = (await convert(document(""))).getPage(0).evaluateDisplayList();
  for (const [name, pictures, properties, shift, before] of [
    ["default wrap after text", picture(), "", 84, false],
    ["inherited distances", picture(), '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"/>', 90, false],
    ["overridden distances", picture(), '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties fo:margin-bottom="0pt"/></style:style>', 84, false],
    ["run-through override", picture(), '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties style:wrap="run-through"/></style:style>', 0, false],
    ["picture in right margin", picture(48, 72, 560), "", 0, false],
    ["picture below text", picture(300), "", 0, false],
    ["top margin intersects first line", picture(60), '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"/>', 102, false],
    ["overlapping bands in reverse order", picture(112, 32) + picture(), "", 108, false],
    ["implicit current page", picture(48, 72, 216, 0), "", 84, true]
  ] as const) {
    const pdf = await convert(document(pictures, properties, before));
    assert.equal(pdf.pageCount, 1, name);
    const actual = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.matrix[4], Math.round(g.baselineY * 1000)]),
      control.glyphs.map(g => [g.unicode, g.matrix[4], Math.round((g.baselineY - shift) * 1000)]), name);
    assert.equal(actual.images.length, name.startsWith("overlapping") ? 2 : 1, name);
  }
});

it("paginates past blocked pages and applies each page's pictures through the SDK", async () => {
  const input = document(picture(0, 756, 216, 2) + picture(0, 756));
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 3);
  for (let page = 0; page < 2; page++) {
    const display = pdf.getPage(page).evaluateDisplayList();
    assert.equal(display.glyphs.length, 0);
    assert.equal(display.images.length, 1);
  }
  const control = (await convert(document(""))).getPage(0).evaluateDisplayList();
  assert.deepEqual(pdf.getPage(2).evaluateDisplayList().glyphs, control.glyphs);
});
