import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-table-image.odt", import.meta.url)));
const media = readZipArchiveEntries(input).get("Pictures/quadrants.png")!;
const encode = (text: string) => new TextEncoder().encode(text);
const previous = encode("previous PDF");
const frame = (width = 72, href = "Pictures/quadrants.png") => `<draw:frame text:anchor-type="as-char" svg:width="${width}pt" svg:height="36pt"><draw:image xlink:href="${href}"/><svg:desc>Picture description</svg:desc></draw:frame>`;
function document(contents: string, image = media) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:table="table" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink"><office:body><office:text>${contents}</office:text></office:body></office:document-content>`),
    "Pictures/quadrants.png": image
  });
}
const row = (left: string, right = "BESIDE image") => `<table:table-row><table:table-cell><text:p>${left}</text:p></table:table-cell><table:table-cell><text:p>${right}</text:p></table:table-cell></table:table-row>`;
async function convert(source: Uint8Array, valid = true) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.odt", source); await writeFuseFile(fs, "/doc.pdf", previous);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.odt"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, valid ? 0 : 1, stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), source);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.odt", "doc.pdf"]);
  const output = await readFuseFile(fs, "/doc.pdf");
  if (!valid) {assert.deepEqual(output, previous); return;}
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), 1);
  return pdf.getPage(0).evaluateDisplayList();
}
it("keeps the attached ODT's exact picture colors and dimensions inside its first table cell", async () => {
  const display = (await convert(input))!;
  assert.equal(display.images.length, 1);
  const image = display.images[0]!, beside = display.glyphs[0]!;
  assert.deepEqual(image.decodedRgba, decodePngImage(media).data);
  assert.deepEqual(image.matrix.slice(0, 4), [72, 0, 0, 36]);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BESIDE image");
  assert.ok(image.matrix[4] + 72 < beside.matrix[4]);
  assert.ok(beside.baselineY > image.matrix[5] && beside.baselineY < image.matrix[5] + 36);
});
for (const pictures of [1, 2]) it(`retains surrounding cell text and sizes rows around ${pictures} pictures`, async () => {
  const source = document(`<table:table>${row(`Précédent &amp;${frame().repeat(pictures)}Following`)}${row("Next", frame())}</table:table><text:p>After table</text:p>`);
  const display = (await convert(source))!;
  assert.equal(display.images.length, pictures + 1);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Précédent &FollowingBESIDE imageNextAfter table");
  const before = display.glyphs[0]!, following = display.glyphs.find(glyph => glyph.unicode === "F")!;
  const beside = display.glyphs.find(glyph => glyph.unicode === "B")!, next = display.glyphs.find(glyph => glyph.unicode === "N")!;
  assert.equal(before.baselineY, beside.baselineY);
  for (const image of display.images.slice(0, pictures)) {
    assert.deepEqual(image.decodedRgba, decodePngImage(media).data);
    assert.equal(image.matrix[4] + 0.1, before.matrix[4]);
    assert.ok(image.matrix[5] + 36 < before.baselineY);
    assert.ok(image.matrix[5] > following.baselineY);
  }
  assert.ok(next.baselineY < following.baselineY);
  const rightImage = display.images[pictures]!;
  assert.equal(rightImage.matrix[4] + 0.1, beside.matrix[4]);
  assert.ok(rightImage.matrix[5] < next.baselineY);
  assert.ok(display.glyphs.find(glyph => glyph.unicode === "A")!.baselineY < rightImage.matrix[5]);
});
it("preserves span formatting across a cell image", async () => {
  const source = createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:fo="fo" xmlns:text="text" xmlns:table="table" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink"><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text><table:table>${row(`<text:span text:style-name="Bold">Before${frame()}After</text:span>Regular`, "Beside")}</table:table></office:text></office:body></office:document-content>`),
    "Pictures/quadrants.png": media
  });
  const display = (await convert(source))!;
  assert.equal(display.images.length, 1);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfterRegularBeside");
  assert.deepEqual(display.glyphs.map(glyph => glyph.fontName), [...Array<string>(11).fill("Helvetica-Bold"), ...Array<string>(13).fill("Helvetica")]);
});
it("fits oversized ODT cell pictures proportionally within the column", async () => {
  const display = (await convert(document(`<table:table>${row(frame(720))}</table:table>`)))!;
  assert.equal(display.images.length, 1);
  const image = display.images[0]!;
  assert.equal(image.matrix[0], 240);
  assert.equal(image.matrix[3], 12);
  assert.ok(image.matrix[4] + image.matrix[0] < display.glyphs[0]!.matrix[4]);
  assert.deepEqual(image.decodedRgba, decodePngImage(media).data);
});
for (const href of ["Pictures/missing.png", "../secret.png", "https://example.test/image.png"])
it(`rejects invalid cell image references atomically: ${href}`, async () => {
  await convert(document(`<table:table>${row(frame(72, href))}</table:table>`), false);
});
it("rejects corrupt ODT cell media atomically", async () => {
  await convert(document(`<table:table>${row(frame())}</table:table>`, Uint8Array.of(1)), false);
});
for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves ODT table source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel table PDF");
  await writeFuseFile(fs, "/doc.odt", input); await writeFuseFile(fs, "/doc.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.odt"], {
    filesystem: {...fs, async publish(...args) {controller.abort(reason); return fs.publish!(...args);}}, signal: controller.signal,
    limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.odt", "doc.pdf"]);
});
