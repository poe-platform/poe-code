import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, dictGet} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const fixture = (story: string, codec: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-gif-pdf/${story}-${codec}.docx`, import.meta.url)));
const lossless = 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}';

// Static 80x40 indexed pictures, displayed at 48x24pt. Recorded LibreOfficeDev
// 24.8.8.0.0 WASM (@matbee/libreoffice-converter 2.7.2) accepts all three stories;
// lossless decoded RGB matches these PNG controls exactly. Unused styles and
// previews are removed; document, story and image bytes remain unchanged.
for (const story of ["body", "header", "footer"]) it(`exports a static GIF in the DOCX ${story}`, async () => {
  const input = fixture(story, "gif-indexed"), original = input.slice(), control = fixture(story, "png-plain");
  const png = [...readZipArchiveEntries(control)].find(([name]) => name.startsWith("word/media/"))![1];
  const pixels = decodePngImage(png), controls = new Map([["/control.docx", control]]);
  const reference = await runSofficeCli(["--convert-to", lossless, "/control.docx"], controls);
  assert.equal(reference.exitCode, 0, reference.stderr);
  const expected = PdfDocument.load(controls.get("/control.pdf")!);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/picture.docx", input);
    for (const format of [lossless, "pdf"]) {
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "/picture.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/picture.pdf"));
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < pdf.pageCount; page++) {
        const display = pdf.getPage(page).evaluateDisplayList(), controlDisplay = expected.getPage(page).evaluateDisplayList();
        assert.deepEqual(display.glyphs, controlDisplay.glyphs, "preserve surrounding text and geometry");
        if (story === "body" && page === 1) {assert.equal(display.images.length, 0); continue;}
        assert.equal(display.images.length, 1);
        const image = display.images[0]!;
        assert.deepEqual([image.width, image.height], [80, 40]);
        assert.deepEqual(image.matrix, controlDisplay.images[0]!.matrix, "preserve story placement and frame dimensions");
        if (format === lossless) assert.deepEqual(image.decodedRgba, pixels.data, "lossless RGB and opacity");
        else assert.ok(image.decodedRgba && image.decodedRgba.length > 0, "default compression renders successfully");
      }
      const colorImages = [...pdf.cos.objects.values()].map(object => object.value).filter(value =>
        value.kind === "stream" && dictGet(value.dict, "ColorSpace")?.kind === "name" &&
        (dictGet(value.dict, "ColorSpace") as {decoded: string}).decoded === "DeviceRGB");
      assert.ok(colorImages.length > 0);
      for (const stream of colorImages) {
        assert.ok(stream.kind === "stream");
        const filter = dictGet(stream.dict, "Filter");
        assert.equal(filter?.kind === "name" ? filter.decoded : undefined, format === lossless ? "FlateDecode" : "DCTDecode");
      }
      assert.deepEqual(await readFuseFile(fs, "/picture.docx"), original);
    }
  } finally {await fs.destroy();}
});

for (const route of ["bytes", "file"] as const) it(`accepts GIF through the ${route} SDK`, async () => {
  const input = fixture("body", "gif-indexed"), files = new Map([["/picture.docx", input]]);
  const fs = createMemoryFuseFileSystem(), args = ["--convert-to", lossless, "/picture.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/picture.docx", input);
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "bytes" ? files.get("/picture.pdf")! : await readFuseFile(fs, "/picture.pdf"));
    assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 1);
  } finally {await fs.destroy();}
});

for (const mode of ["malformed", "backing", "cancel", "output limit"] as const) it(`keeps GIF PDF output atomic on ${mode} failure`, async t => {
  const parts = readZipArchiveEntries(fixture("body", "gif-indexed"));
  if (mode === "malformed") {
    const name = [...parts.keys()].find(name => name.endsWith(".gif"))!;
    parts.set(name, parts.get(name)!.slice(0, 8));
  }
  const input = createStoredZipArchive(Object.fromEntries(parts)), saved = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("GIF backing failure");
  let injected = false, stderr = "";
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function(this: PagedStorage, length: number) {
    if (length === 80 * 40 * 4) {
      injected = true;
      if (mode === "backing") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return allocate.call(this, length);
  });
  try {
    await writeFuseFile(fs, "/picture.docx", input); await writeFuseFile(fs, "/picture.pdf", saved);
    const pending = createSofficeCommand(mode === "output limit" ? {limits: {maxOutputBytes: 10}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", lossless, "/picture.docx"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (mode === "cancel" || mode === "output limit") await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
    else {
      assert.equal((await pending).exitCode, 1);
      assert.ok(stderr.includes(mode === "malformed" ? "Invalid referenced DOCX image" : failure.message), stderr);
    }
    if (mode === "backing" || mode === "cancel") assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/picture.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/picture.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["picture.docx", "picture.pdf"]);
  } finally {await fs.destroy();}
});
