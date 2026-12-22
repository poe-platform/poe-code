import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-paragraph-picture/reference.json" with {type: "json"};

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

for (const expected of reference.cases) it(`places ${expected.file} relative to its owning paragraph`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-paragraph-picture/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSha256);
  const control = await convert(new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-page-picture/${expected.file.split("-")[0]}-no-picture.odt`, import.meta.url))));
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, expected.pages.length);
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index), actual = page.evaluateDisplayList(), baseline = control.getPage(index).evaluateDisplayList();
    assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY]), baseline.glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY]));
    assert.equal(actual.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), expected.pages[index]!.text.replaceAll(" ", ""));
    assert.equal(actual.images.length, expected.pages[index]!.images.length);
    for (const [at, image] of actual.images.entries()) {
      const recorded = expected.pages[index]!.images[at]!;
      assert.deepEqual(image.matrix, [72, 0, 0, 36, recorded.bbox[0], page.height - recorded.bbox[1]! - 36]);
      assert.deepEqual([image.width, image.height], recorded.size);
      if (expected.file.startsWith("png")) {
        const rgb = image.decodedRgba!.filter((_, at) => at % 4 !== 3);
        assert.equal(createHash("sha256").update(rgb).digest("hex"), recorded.pixelsSHA256);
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

function document(body: string, preceding = 0) {
  const ns = 'xmlns:office="office" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:style="style" xmlns:fo="fo"';
  return createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office ${ns}>
      <style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-left="24pt" fo:margin-top="7pt" fo:margin-bottom="9pt" fo:text-indent="13pt"/><style:text-properties fo:font-size="12pt"/></style:style>
      <style:style style:name="Base" style:family="graphic"><style:graphic-properties style:horizontal-rel="paragraph" style:vertical-rel="paragraph" style:horizontal-pos="from-left" style:vertical-pos="from-top"/></style:style>
      <style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"/>
      ${"<text:p>Before</text:p>".repeat(preceding)}<text:p text:style-name="P">${body}</text:p><text:p>Following</text:p></office>`),
    "styles.xml": new TextEncoder().encode(`<office ${ns}><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="200pt" fo:page-height="144pt" fo:margin="18pt"/></style:page-layout><style:master-page style:name="Standard" style:page-layout-name="Layout"/></office>`),
    "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
  });
}

const frame = '<draw:frame draw:style-name="Picture" text:anchor-type="paragraph" svg:x="7pt" svg:y="9pt" svg:width="12pt" svg:height="6pt"><draw:image xlink:href="image.png"/></draw:frame>';

for (const [body, preceding] of [["Alpha @ Gamma Delta Epsilon Zeta @", 0], ["Alpha @ Gamma", 7], ["@", 0]] as const)
it(`preserves paragraph wrapping, margins and pagination: ${body}, ${preceding} preceding`, async () => {
  const control = await convert(document(body.replaceAll("@", ""), preceding));
  const pdf = await convert(document(body.replaceAll("@", frame), preceding));
  assert.equal(pdf.pageCount, control.pageCount);
  let images = 0;
  for (let index = 0; index < pdf.pageCount; index++) {
    const actual = pdf.getPage(index).evaluateDisplayList(), baseline = control.getPage(index).evaluateDisplayList();
    assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY]), baseline.glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY]));
    if (body !== "@" && !baseline.glyphs.some(g => g.unicode === "A")) assert.equal(actual.images.length, 0);
    for (const image of actual.images) {
      assert.equal(image.matrix[4], 49, "paragraph indent contributes; first-line text indent does not");
      assert.equal(pdf.getPage(index).height - image.matrix[5] - 6, preceding ? 27 : 34, "vertical offset starts at the laid-out paragraph top");
      if (preceding) assert.equal(index, 1, "picture follows automatic paragraph pagination");
      images++;
    }
  }
  assert.equal(images, body.split("@").length - 1);
});

for (const failure of ["limit", "cancel"] as const) it(`preserves paragraph picture input and output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`Alpha ${frame} Gamma`), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], {
      filesystem: {...fs, async read(...args) {
        const bytes = await fs.read(...args);
        if (failure === "cancel") controller.abort(new Error("cancel paragraph picture"));
        return bytes;
      }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => error instanceof Error && error.message.toLowerCase().includes(failure));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
