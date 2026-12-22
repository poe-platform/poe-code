import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-picture-parallel/reference.json" with {type: "json"};
import leftReference from "./fixtures/odt-picture-left/reference.json" with {type: "json"};
import rightReference from "./fixtures/odt-picture-right/reference.json" with {type: "json"};
import dynamicReference from "./fixtures/odt-picture-dynamic.json" with {type: "json"};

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

function rows(display: PdfDisplayList) {
  const rows: {baseline: number; segments: {x: number; text: string}[]}[] = [];
  let previousX = -Infinity;
  for (const glyph of display.glyphs) {
    if (rows.at(-1)?.baseline !== glyph.baselineY) {
      rows.push({baseline: glyph.baselineY, segments: []});
      previousX = -Infinity;
    }
    const segments = rows.at(-1)!.segments;
    if (glyph.matrix[4] - previousX > 30) segments.push({x: glyph.matrix[4], text: ""});
    segments.at(-1)!.text += glyph.unicode;
    previousX = glyph.matrix[4];
  }
  for (const row of rows) for (const segment of row.segments) segment.text = segment.text.trim();
  return rows;
}

for (const expected of [...reference.cases, ...leftReference.cases, ...rightReference.cases, ...dynamicReference.cases]) it(`applies recorded PDF side wrapping (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-wrap/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const kind = expected.file.includes("jpeg") ? "jpeg" : "png";
  const controlInput = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-layer/odt-picture-wrap-${kind}-through-front.odt`, import.meta.url)));
  const control = (await convert(controlInput)).getPage(0).evaluateDisplayList();
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList(), actual = rows(display);
  assert.deepEqual(actual.map(row => row.segments.map(segment => segment.text)), expected.rows.map(row => row.segments.map(segment => segment.text)));
  for (const [index, row] of actual.entries()) {
    const recorded = expected.rows[index]!;
    assert.ok(Math.abs(control.glyphs[0]!.baselineY - row.baseline - recorded.shift) < 0.001, `line ${index} vertical continuation`);
    for (const [i, segment] of row.segments.entries())
      assert.ok(Math.abs(segment.x - control.glyphs[0]!.matrix[4] - (recorded.segments[i]!.x - 54.1)) < 0.001, `line ${index} segment ${i} origin`);
  }
  assert.equal(display.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), control.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""));
  assert.equal(display.images.length, 1);
  const image = display.images[0]!, recorded = expected.images[0]!;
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

function document(pictures: string, styles = "", before = false, text = Array.from({length: 48}, (_, i) => `A${String(i + 1).padStart(2, "0")}`).join(" "), wrap = "parallel") {
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:fo="fo"';
  return createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office ${ns}>
      <style:default-style style:family="graphic"><style:graphic-properties style:wrap="${wrap}"/></style:default-style>
      <style:style style:name="Base" style:family="graphic"><style:graphic-properties fo:margin="6pt"/></style:style>
      <style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-top="36pt" fo:margin-bottom="36pt" fo:margin-left="54pt" fo:margin-right="54pt"/></style:page-layout>
      <style:master-page style:name="Standard" style:page-layout-name="Page"/></office>`),
    "content.xml": new TextEncoder().encode(`<office ${ns}>
      <style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="100%"/><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:style>
      ${styles}<text:p text:style-name="P">${before ? pictures : ""}${text}${before ? "" : pictures}</text:p><text:p text:style-name="P">Following</text:p></office>`),
    "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
  });
}

function picture(x = 216, width = 72, page = 1, y = 48, height = 72) {
  return `<draw:frame draw:style-name="Picture" text:anchor-type="page"${page ? ` text:anchor-page-number="${page}"` : ""} svg:x="${x}pt" svg:y="${y}pt" svg:width="${width}pt" svg:height="${height}pt"><draw:image xlink:href="image.png"/></draw:frame>`;
}

it("resolves inherited wrapping, source order, narrow areas and overlapping pictures", async () => {
  const control = (await convert(document(""))).getPage(0).evaluateDisplayList();
  for (const [name, pictures, styles, before, starts, labels] of [
    ["default wrap after text", picture(), "", false, [54, 288], ["A01", "A05"]],
    ["implicit page", picture(216, 72, 0), "", true, [54, 288], ["A01", "A05"]],
    ["inherited margins", picture(), '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"/>', false, [54, 294], ["A01", "A05"]],
    ["negative paragraph indent", picture(), '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-left="-12pt"/></style:default-style>', false, [42, 288], ["A01", "A05"]],
    ["overlapping pictures in reverse order", picture(250) + picture(), "", false, [54, 322], ["A01", "A05"]],
    ["three areas", picture(400) + picture(), "", false, [54, 288, 472], ["A01", "A05", "A08"]],
    ["left area cannot fit a word", picture(84), "", false, [156], ["A01"]],
    ["picture outside paragraph", picture(560), "", false, [54], ["A01"]],
    ["foreground override", picture(), '<style:style style:name="Picture" style:family="graphic"><style:graphic-properties style:wrap="run-through"/></style:style>', false, [54], ["A01"]]
  ] as const) {
    const pdf = await convert(document(pictures, styles, before)), display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.pageCount, 1, name);
    const first = rows(display)[0]!;
    assert.deepEqual(first.segments.map(segment => Math.round(segment.x)), starts, name);
    assert.deepEqual(first.segments.map(segment => segment.text.slice(0, 3)), labels, name);
    assert.equal(display.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), control.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), name);
    if (starts.length === 1 && starts[0] === 54) assert.deepEqual(display.glyphs, control.glyphs, name);
  }
});

for (const wrap of ["parallel", "left", "right", "dynamic"]) it(`paginates blocked areas and wraps ${wrap} on the next page through the SDK`, async () => {
  const input = document(picture(0, 612, 1, 0, 756) + picture(216, 72, 2), "", false, undefined, wrap);
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.length, 0);
  assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 1);
  const control = (await convert(document(picture(), "", false, undefined, wrap))).getPage(0).evaluateDisplayList();
  assert.deepEqual(pdf.getPage(1).evaluateDisplayList().glyphs, control.glyphs);
  assert.deepEqual(pdf.getPage(1).evaluateDisplayList().images.map(image => image.matrix), control.images.map(image => image.matrix));
});

it("resolves left-only styles, margins, source order and areas too narrow for a word", async () => {
  const control = (await convert(document(""))).getPage(0).evaluateDisplayList();
  for (const [name, pictures, styles, before, firstLine, shift] of [
    ["default wrap after text", picture(), "", false, "A01 A02 A03 A04", 0],
    ["implicit page", picture(216, 72, 0), "", true, "A01 A02 A03 A04", 0],
    ["inherited margins", picture(), '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties fo:margin-left="24pt"/></style:style>', false, "A01 A02 A03", 0],
    ["overlapping pictures in reverse order", picture(250) + picture(), "", false, "A01 A02 A03 A04", 0],
    ["left area cannot fit a word", picture(84), "", false, rows(control)[0]!.segments[0]!.text, 84],
    ["picture outside paragraph", picture(560), "", false, rows(control)[0]!.segments[0]!.text, 0],
    ["foreground override", picture(), '<style:style style:name="Picture" style:family="graphic"><style:graphic-properties style:wrap="run-through"/></style:style>', false, rows(control)[0]!.segments[0]!.text, 0]
  ] as const) {
    const pdf = await convert(document(pictures, styles, before, undefined, "left")), display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.pageCount, 1, name);
    const first = rows(display)[0]!;
    assert.deepEqual(first.segments, [{x: control.glyphs[0]!.matrix[4], text: firstLine}], name);
    assert.ok(Math.abs(control.glyphs[0]!.baselineY - first.baseline - shift) < 0.001, name);
    assert.equal(display.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), control.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), name);
    if (firstLine === rows(control)[0]!.segments[0]!.text && !shift) assert.deepEqual(display.glyphs, control.glyphs, name);
  }
});

it("resolves right-only styles, margins, source order and areas too narrow for a word", async () => {
  const control = (await convert(document(""))).getPage(0).evaluateDisplayList();
  const fullLine = rows(control)[0]!.segments[0]!.text;
  for (const [name, pictures, styles, before, x, firstLine, shift] of [
    ["default wrap after text", picture(), "", false, 288, "A01 A02 A03 A04 A05 A06 A07", 0],
    ["implicit page", picture(216, 72, 0), "", true, 288, "A01 A02 A03 A04 A05 A06 A07", 0],
    ["inherited margins", picture(), '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties fo:margin-right="24pt"/></style:style>', false, 312, "A01 A02 A03 A04 A05 A06", 0],
    ["overlapping pictures in reverse order", picture(250) + picture(), "", false, 322, "A01 A02 A03 A04 A05 A06", 0],
    ["right area cannot fit a word", picture(456), "", false, 54, fullLine, 84],
    ["picture outside paragraph", picture(560), "", false, 54, fullLine, 0],
    ["foreground override", picture(), '<style:style style:name="Picture" style:family="graphic"><style:graphic-properties style:wrap="run-through"/></style:style>', false, 54, fullLine, 0],
    ["picture below text", picture(216, 72, 1, 300), "", false, 54, fullLine, 0]
  ] as const) {
    const pdf = await convert(document(pictures, styles, before, undefined, "right")), display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.pageCount, 1, name);
    const first = rows(display)[0]!;
    assert.deepEqual(first.segments.map(segment => segment.text), [firstLine], name);
    assert.ok(Math.abs(first.segments[0]!.x - control.glyphs[0]!.matrix[4] - (x - 54)) < 0.001, name);
    assert.ok(Math.abs(control.glyphs[0]!.baselineY - first.baseline - shift) < 0.001, name);
    assert.equal(display.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), control.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), name);
    if (firstLine === fullLine && !shift) assert.deepEqual(display.glyphs, control.glyphs, name);
  }
});

it("selects optimal sides using inherited margins, available space and source order", async () => {
  const control = (await convert(document(""))).getPage(0).evaluateDisplayList();
  for (const [name, pictures, styles, before, starts, shift] of [
    ["wide picture chooses right", picture(), "", false, [288], 0],
    ["wide picture chooses left on a tie", picture(270), "", false, [54], 0],
    ["narrow picture uses both sides", picture(216, 40), "", false, [54, 256], 0],
    ["inherited margins cross the width threshold", picture(216, 40), '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"/>', false, [262], 0],
    ["left side just below minimum", picture(110.65, 40), "", false, [150.65], 0],
    ["left side at minimum", picture(110.7, 40), "", false, [54, 150.7], 0],
    ["right side below minimum", picture(461.35, 40), "", false, [54], 0],
    ["neither side has room", picture(94, 424), "", false, [54], 84],
    ["implicit current page", picture(216, 72, 0), "", true, [288], 0],
    ["picture outside paragraph", picture(560), "", false, [54], 0],
    ["picture below text", picture(216, 72, 1, 300), "", false, [54], 0],
    ["foreground override", picture(), '<style:style style:name="Picture" style:family="graphic"><style:graphic-properties style:wrap="run-through"/></style:style>', false, [54], 0]
  ] as const) {
    const pdf = await convert(document(pictures, styles, before, undefined, "dynamic"));
    assert.equal(pdf.pageCount, 1, name);
    const display = pdf.getPage(0).evaluateDisplayList(), first = rows(display)[0]!;
    assert.deepEqual(first.segments.map(segment => Number((segment.x - control.glyphs[0]!.matrix[4] + 54).toFixed(2))), starts, name);
    assert.ok(Math.abs(control.glyphs[0]!.baselineY - first.baseline - shift) < 0.001, name);
    assert.equal(display.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), control.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), name);
    if (starts.length === 1 && starts[0] === 54 && !shift && name !== "right side below minimum" && name !== "wide picture chooses left on a tie")
      assert.deepEqual(display.glyphs, control.glyphs, name);
  }
});

it("uses one baseline and line height for different fonts on both sides", async () => {
  const text = 'A01 A02 A03 A04 <text:span text:style-name="Tall">A05</text:span> A06 A07 A08 A09 A10 A11 A12 A13 A14 A15';
  const styles = '<style:style style:name="Tall" style:family="text"><style:text-properties fo:font-size="36pt"/></style:style>';
  const display = (await convert(document(picture(), styles, false, text))).getPage(0).evaluateDisplayList();
  const actual = rows(display);
  assert.deepEqual(actual[0]!.segments.map(segment => segment.text), ["A01 A02 A03 A04", "A05 A06 A07 A08 A09 A10"]);
  const controlText = 'A01 A02 A03 A04 <text:span text:style-name="Tall">A05</text:span> A06 A07 A08 A09 A10<text:line-break/>A11 A12 A13 A14 A15';
  const control = rows((await convert(document("", styles, false, controlText))).getPage(0).evaluateDisplayList());
  assert.deepEqual(actual.map(row => row.baseline), control.map(row => row.baseline));
  assert.equal(actual.flatMap(row => row.segments).map(segment => segment.text).join(" "), "A01 A02 A03 A04 A05 A06 A07 A08 A09 A10 A11 A12 A13 A14 A15 Following");
});

for (const wrap of ["parallel", "left", "right", "dynamic"]) it(`recomputes ${wrap} areas when ordinary text flows onto a picture's page`, async () => {
  const text = Array.from({length: 600}, (_, i) => `A${String(i).padStart(3, "0")}`).join(" ");
  const pdf = await convert(document(picture(216, 72, 2), "", false, text, wrap));
  assert.equal(pdf.pageCount, 2);
  const second = pdf.getPage(1).evaluateDisplayList();
  assert.deepEqual(rows(second)[0]!.segments.map(segment => Math.round(segment.x)), wrap === "left" ? [54] : wrap === "right" || wrap === "dynamic" ? [288] : [54, 288]);
  const labels = [pdf.getPage(0).evaluateDisplayList(), second].flatMap(display => display.glyphs).map(g => g.unicode).join("").replaceAll(" ", "");
  assert.equal(labels, text.replaceAll(" ", "") + "Following");
});
