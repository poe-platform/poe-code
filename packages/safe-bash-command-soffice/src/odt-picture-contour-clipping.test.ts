import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, dictGet} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-picture-contour-clipping/reference.json" with {type: "json"};

const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-picture-contour-clipping/inputs.zip", import.meta.url))));

for (const expected of reference.cases) it(`clips picture paint to the authored contour (${expected.file})`, async () => {
  const input = inputs.get(expected.file)!;
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) { assert.ok(args[3] <= 16384); return backing.read(...args); },
    async write(...args: Parameters<NonNullable<typeof backing.write>>) { assert.ok(args[3].length <= 16384); return backing.write!(...args); }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    const output = await readFuseFile(backing, "/input.pdf"), pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(display.glyphs.length, 0);
    assert.equal(display.images.length, 1);
    assert.deepEqual(display.images[0]!.matrix.map(value => Math.round(value)), [144, 0, 0, 108, 216, 636]);
    const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
    if (expected.file.includes("jpeg")) {
      const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
        if (value.kind !== "stream") return false;
        const filter = dictGet(value.dict, "Filter");
        return filter?.kind === "name" && filter.decoded === "DCTDecode";
      });
      assert.ok(stream?.kind === "stream");
      assert.deepEqual(stream.rawBytes, media, "retain original JPEG bytes");
    } else assert.deepEqual(display.images[0]!.decodedRgba, decodePngImage(media).data, "retain original PNG pixels");
    for (const key of Object.keys(reference.points) as (keyof typeof reference.points)[]) {
      const [x, y] = reference.points[key];
      for (const dpi of [72, 144, 288] as const) {
        const pixel = page.renderToBitmap({dpi, cropRect: {x: x! * dpi / 72, y: y! * dpi / 72, width: 1, height: 1}}).data;
        const recorded = expected.samples[key];
        for (let channel = 0; channel < 3; channel++)
          assert.ok(Math.abs(pixel[channel]! - recorded[channel]!) <= 2, `${key} at ${dpi} DPI: ${pixel.slice(0, 3)} vs ${recorded}`);
      }
    }
    if (expected.file.endsWith("png-notch-full.odt")) {
      const files = new Map([["/input.odt", input]]);
      const sdk = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], files);
      assert.equal(sdk.exitCode, 0, sdk.stderr);
      assert.deepEqual(files.get("/input.pdf"), output);
      assert.deepEqual(files.get("/input.odt"), input);
    }
  } finally { await backing.destroy(); }
});
