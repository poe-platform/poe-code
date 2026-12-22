import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, dictGet} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/odt-picture-brightness/reference.json" with {type: "json"};

// Original ODT inputs and decoded RGB hashes from recorded LibreOffice WASM PDFs.
for (const route of ["command", "sync"] as const) for (const kind of ["png", "jpeg"])
it(`matches recorded ODT ${kind} brightness, contrast composition and local resets (${route})`, async () => {
  let baseline: ReturnType<ReturnType<ReturnType<typeof PdfDocument.load>["getPage"]>["evaluateDisplayList"]>;
  for (const expected of reference.cases.filter(value => value.kind === kind)) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-picture-brightness/${expected.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
    const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"];
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0, expected.file);
      assert.deepEqual(files.get("/input.odt"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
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
