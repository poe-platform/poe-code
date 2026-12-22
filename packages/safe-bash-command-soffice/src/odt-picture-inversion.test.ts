import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {inflateSync} from "node:zlib";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument, dictGet, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, createStoredZipArchive, runSofficeCliSync, runSofficeCli} from "./index.js";
import {retainPdfImage} from "./retained-pdf-image.js";
import reference from "./fixtures/odt-picture-inversion/reference.json" with {type: "json"};

// Original ODT inputs and decoded RGB hashes from recorded LibreOffice WASM PDFs.
for (const group of ["png", "jpeg", "inheritance"])
it(`matches recorded ODT ${group} color inversion and local resets`, async () => {
  let baseline: ReturnType<ReturnType<ReturnType<typeof PdfDocument.load>["getPage"]>["evaluateDisplayList"]>;
  for (const expected of reference.cases.filter(value => value.group === group)) {
    const kind = expected.kind;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-picture-inversion/${expected.file}`, import.meta.url)));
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
      if (kind === "jpeg" && ["baseline", "invert-false"].includes(expected.mode)) {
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

for (const route of ["sync", "async"] as const)
it(`inverts standalone pictures without changing alpha (${route})`, async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink"><office:automatic-styles><style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:color-inversion="true"/></style:style></office:automatic-styles><office:body><office:text><draw:frame draw:style-name="Picture" text:anchor-type="page" svg:x="10pt" svg:y="20pt" svg:width="24pt" svg:height="12pt"><draw:image xlink:href="picture.png"/></draw:frame><text:p>After</text:p></office:text></office:body></office:document-content>'),
    "picture.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)})
  });
  const files = new Map([["/input.odt", input]]), original = input.slice();
  const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  const image = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
  assert.deepEqual(image.decodedRgba, Uint8Array.of(30, 220, 210, 128));
});

for (const mode of ["success", "write", "cancel"] as const)
it(`keeps inverted image storage bounded and preserves source bytes (${mode})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const png = encodePng({width: 80, height: 80, data: Uint8Array.from({length: 80 * 80 * 4}, (_, i) => [225, 35, 45, 128][i % 4]!)});
  const position = await storage.append(png), failure = new Error("inversion interrupted");
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return (offset: number, length: number) => {assert.ok(length <= 16384); return target.read(offset, length);};
    if (key === "write") return (offset: number, bytes: Uint8Array) => {assert.ok(bytes.length <= 16384); return target.write(offset, bytes);};
    if (key === "append") return (bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384);
      if (mode === "write") throw failure;
      if (mode === "cancel") controller.abort(failure);
      return target.append(bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const pending = retainPdfImage(backing, {position, size: png.length, width: 80, height: 80, colorInversion: true}, controller.signal);
    if (mode !== "success") await assert.rejects(pending, error => error === failure);
    else {
      const image = await pending;
      assert.ok(image);
      assert.deepEqual(inflateSync(await storage.read(image.position, image.size)), Buffer.from(Uint8Array.from({length: 80 * 80 * 3}, (_, i) => [30, 220, 210][i % 3]!)));
      assert.deepEqual(await storage.read(image.alpha!, 80 * 80), new Uint8Array(80 * 80).fill(128));
    }
    if (mode !== "cancel") assert.deepEqual(await storage.read(position, png.length), png);
  } finally {await storage.close(); await fs.destroy();}
});
