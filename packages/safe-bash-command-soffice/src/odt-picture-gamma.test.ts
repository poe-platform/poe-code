import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {inflateSync} from "node:zlib";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import {gammaPicturePixels} from "./odt-image.js";
import {retainPdfImage} from "./retained-pdf-image.js";
import references from "./fixtures/odt-picture-gamma/wasm.json" with {type: "json"};

// Original ODTs and RGB hashes recorded with @matbee/libreoffice-converter
// 2.7.2 (LibreOffice 24.8.8 WASM). No live reference converter is run in tests.
for (const route of ["sync", "command"] as const)
it(`applies local ODT gamma to PNG/JPEG and preserves controls and geometry (${route})`, async () => {
  const baselines = new Map<string, PdfDisplayList>();
  for (const reference of references) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-gamma/${reference.name}.odt`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);
    const original = input.slice(), files = new Map([["/doc.odt", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.odt", input);
      const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.odt"];
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0, reference.name);
      assert.deepEqual(files.get("/doc.odt"), original);
      assert.deepEqual(await readFuseFile(fs, "/doc.odt"), original);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const image = display.images[0]!, kind = reference.name.startsWith("jpeg") ? "jpeg" : "png";
      assert.deepEqual([image.width, image.height], [24, 12]);
      if (reference.name.endsWith("baseline")) baselines.set(kind, display);
      else {
        const baseline = baselines.get(kind)!;
        assert.deepEqual(image.matrix, baseline.images[0]!.matrix, reference.name);
        assert.deepEqual(display.glyphs, baseline.glyphs, `${reference.name}: text placement and paint`);
      }
      if (kind === "jpeg" && (reference.name.endsWith("baseline") || reference.name.endsWith("gamma100"))) {
        // Identity gamma retains the original JPEG bytes and decoder rounding.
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
        assert.equal(createHash("sha256").update(rgb).digest("hex"), reference.pixelsSHA256, reference.name);
      }
    } finally {await fs.destroy();}
  }
});

for (const route of ["sync", "async"] as const)
it(`applies gamma after RGB offsets and clamping in a non-inline picture and keeps alpha (${route})`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "content.xml": encode('<office xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:style="style"><style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:red="25%" draw:green="-25%" draw:blue="25%" draw:gamma="200%"/></style:style><text:text><text:p><draw:frame draw:style-name="Picture" text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="image.png"/></draw:frame></text:p></text:text></office>'),
    "image.png": encodePng({width: 2, height: 1, data: Uint8Array.of(225, 35, 45, 128, 25, 70, 220, 64)})
  });
  const files = new Map([["/doc.odt", input]]);
  const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const image = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
  assert.deepEqual(image.decodedRgba, Uint8Array.of(255, 0, 167, 128, 151, 39, 255, 64));
});

it("matches the recorded combined RGB/gamma/inversion samples at the gamma stage", () => {
  // Recorded PNG quadrants after the preceding +25% red/-25% green/+25%
  // blue offsets and clamp. Gamma owns this stage; inversion follows it.
  const pixels = Uint8Array.of(255, 0, 109, 128, 94, 121, 129, 128, 89, 6, 255, 128, 255, 131, 89, 128);
  gammaPicturePixels(pixels, 2);
  const inverted = pixels.map((value, index) => index % 4 === 3 ? value : 255 - value);
  assert.deepEqual(inverted, Uint8Array.of(0, 255, 88, 128, 100, 79, 74, 128, 104, 216, 0, 128, 0, 72, 104, 128));
});

it("keeps the original picture bytes when exporting ODT gamma to DOCX", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-picture-gamma/jpeg-gamma200.odt", import.meta.url)));
  const files = new Map([["/doc.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/doc.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const original = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
  const media = [...readZipArchiveEntries(files.get("/doc.docx")!)].filter(([name]) => name.startsWith("word/media/"));
  assert.equal(media.length, 1);
  assert.deepEqual(media[0]![1], original);
});

for (const cancel of [false, true]) it(`keeps gamma image IO bounded and source bytes intact (cancel=${cancel})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const png = encodePng({width: 80, height: 80, data: Uint8Array.from({length: 80 * 80 * 4}, (_, i) => [225, 35, 45, 128][i % 4]!)});
  const position = await storage.append(png), failure = new Error("cancel gamma output");
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return (offset: number, length: number) => {assert.ok(length <= 16384); return target.read(offset, length);};
    if (key === "write") return (offset: number, bytes: Uint8Array) => {assert.ok(bytes.length <= 16384); return target.write(offset, bytes);};
    if (key === "append") return (bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384);
      if (cancel) controller.abort(failure);
      return target.append(bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const result = retainPdfImage(backing, {position, size: png.length, width: 80, height: 80, gamma: 0.5}, controller.signal);
    if (cancel) await assert.rejects(result, error => error === failure);
    else {
      const image = await result;
      assert.ok(image && "alpha" in image);
      assert.deepEqual(inflateSync(await storage.read(image.position, image.size)), Buffer.from(Uint8Array.from({length: 80 * 80 * 3}, (_, i) => [199, 5, 8][i % 3]!)));
      assert.deepEqual(await storage.read(image.alpha, 80 * 80), new Uint8Array(80 * 80).fill(128));
      assert.deepEqual(await storage.read(position, png.length), png);
    }
  } finally {await storage.close(); await fs.destroy();}
});
