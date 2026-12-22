import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-char-picture/reference.json" with {type: "json"};

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-character-picture/${name}`, import.meta.url)));

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "--outdir", "/output", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

for (const expected of reference.cases) it(`renders the character-relative picture on its owning text page: ${expected.file}`, async () => {
  const input = fixture(expected.file);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSha256);
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, expected.pages.length);
  for (const [index, recorded] of expected.pages.entries()) {
    const page = pdf.getPage(index), actual = page.evaluateDisplayList();
    assert.equal(actual.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), recorded.text.replaceAll(" ", ""));
    assert.equal(actual.images.length, recorded.images.length);
    if (actual.images.length) assert.equal(actual.operations?.at(-1)?.kind, "image", "foreground picture paints after surrounding text");
    for (const [i, image] of actual.images.entries()) {
      const bounds = recorded.images[i]!.bbox;
      assert.deepEqual([image.width, image.height], [24, 12]);
      assert.deepEqual(image.matrix.slice(0, 4), [72, 0, 0, 36]);
      // The existing renderer has sub-point font and PDF coordinate rounding differences.
      assert.ok(Math.abs(image.matrix[4] - bounds[0]!) < 0.2, `left: ${image.matrix[4]}`);
      assert.ok(Math.abs(page.height - image.matrix[5] - 36 - bounds[1]!) < 0.2, `top: ${page.height - image.matrix[5] - 36}`);
      if (expected.file.startsWith("png")) {
        const rgb = image.decodedRgba!.filter((_, i) => i % 4 !== 3);
        assert.equal(createHash("sha256").update(rgb).digest("hex"), recorded.images[i]!.pixelsSHA256);
      } else {
        const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
        const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
          if (value.kind !== "stream") return false;
          const filter = dictGet(value.dict, "Filter");
          return filter?.kind === "name" && filter.decoded === "DCTDecode";
        });
        assert.ok(stream?.kind === "stream");
        assert.deepEqual(stream.rawBytes, media);
      }
    }
  }
});

function document(body: string) {
  return createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:style="style" xmlns:fo="fo">
      <style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-right="370pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style>
      <style:style style:name="Base" style:family="graphic"><style:graphic-properties style:horizontal-rel="char" style:vertical-rel="char" style:horizontal-pos="from-left" style:vertical-pos="from-top"/></style:style>
      <style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"/>
      <text:p text:style-name="P">${body}</text:p><text:p>After</text:p></office>`),
    "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
  });
}
const frame = '<draw:frame draw:style-name="Picture" text:anchor-type="char" svg:x="24pt" svg:y="36pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="image.png"/></draw:frame>';

for (const body of ["Al@pha Gamma Delta Epsilon Zeta@", "@Alpha Gamma<text:line-break/>Delta@ Epsilon Zeta", "سلام @After", "@"])
it(`keeps character pictures out of text wrapping and line metrics: ${body}`, async () => {
  const control = await convert(document(body.replaceAll("@", "")));
  const pdf = await convert(document(body.replaceAll("@", frame)));
  assert.equal(pdf.pageCount, control.pageCount);
  let pictures = 0;
  for (let i = 0; i < pdf.pageCount; i++) {
    const actual = pdf.getPage(i).evaluateDisplayList(), baseline = control.getPage(i).evaluateDisplayList();
    assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.baselineY]), baseline.glyphs.map(g => [g.unicode, g.baselineY]));
    for (const [index, glyph] of actual.glyphs.entries()) {
      // A picture divides PDF text portions; their advances round independently
      // within one twip, without changing the line breaks or vertical metrics.
      assert.ok(Math.abs(glyph.matrix[4] - baseline.glyphs[index]!.matrix[4]) < 0.05);
    }
    pictures += actual.images.length;
  }
  assert.equal(pictures, body.split("@").length - 1);
});

for (const failure of ["limit", "cancel"] as const) it(`keeps character picture conversion atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture("png-char.odt"), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], {
      filesystem: {...fs, async read(...args) {
        const bytes = await fs.read(...args);
        if (failure === "cancel") controller.abort(new Error("cancel character picture"));
        return bytes;
      }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => error instanceof Error && error.message.toLowerCase().includes(failure));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
