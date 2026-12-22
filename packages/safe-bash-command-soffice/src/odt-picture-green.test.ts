import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/odt-picture-green/reference.json" with {type: "json"};

// Original ODT inputs and decoded RGB hashes from recorded LibreOffice WASM PDFs.
for (const group of ["png", "jpeg", "inheritance"])
it(`matches recorded ODT ${group} green adjustment and local resets`, async () => {
  let baseline: ReturnType<ReturnType<ReturnType<typeof PdfDocument.load>["getPage"]>["evaluateDisplayList"]>;
  for (const expected of reference.cases.filter(value => value.group === group)) {
    const kind = expected.kind;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-picture-green/${expected.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
    const original = input.slice(), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"];
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0, expected.file);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList(), image = display.images[0]!;
      assert.equal(display.images.length, 1);
      assert.deepEqual([image.width, image.height], [24, 12]);
      if (expected.mode === "baseline") baseline = display;
      else {
        assert.deepEqual(image.matrix, baseline!.images[0]!.matrix, `${expected.file}: picture geometry`);
        assert.deepEqual(display.glyphs, baseline!.glyphs, `${expected.file}: text geometry`);
      }
      if (kind === "jpeg" && expected.mode === "baseline") {
        // The unchanged JPEG stays encoded; independent PDF IDCT rounding differs.
        const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
        const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
          if (value.kind !== "stream") return false;
          const filter = dictGet(value.dict, "Filter");
          return filter?.kind === "name" && filter.decoded === "DCTDecode";
        });
        assert.ok(stream?.kind === "stream");
        assert.deepEqual(stream.rawBytes, media);
      } else {
        const rgb = image.decodedRgba!.filter((_, index) => index % 4 !== 3);
        assert.equal(createHash("sha256").update(rgb).digest("hex"), expected.rgbSha256, expected.file);
      }
    } finally {await fs.destroy();}
  }
});

it("preserves alpha and combines green with brightness before clipping in the sync API", () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink"><office:automatic-styles><style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:green="+25%" draw:luminance="-25%"/></style:style></office:automatic-styles><office:body><office:text><draw:frame draw:style-name="Picture" text:anchor-type="page" svg:x="10pt" svg:y="20pt" svg:width="24pt" svg:height="12pt"><draw:image xlink:href="picture.png"/></draw:frame><text:p>After</text:p></office:text></office:body></office:document-content>'),
    "picture.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)})
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  const image = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
  assert.deepEqual(image.decodedRgba, Uint8Array.of(161, 35, 0, 128));
});
