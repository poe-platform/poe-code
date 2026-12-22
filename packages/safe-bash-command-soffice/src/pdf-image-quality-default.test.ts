import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// Recorded WASM exports use Q80 for bare/nonempty filters and Q90 for {}.
// Compare quantization independently of the separately owned JPEG sampling.
const reference = JSON.parse(readFileSync(new URL("./fixtures/pdf-image-quality-default.json", import.meta.url), "utf8"));
const lossy = {UseLosslessCompression: {type: "boolean", value: "false"}};
const cases = [
  ["lossy without Quality", lossy, 80],
  ["bare", undefined, 80],
  ["empty", {}, 90],
  ["typed Q80", {...lossy, Quality: {type: "long", value: "80"}}, 80],
  ["typed Q90", {...lossy, Quality: {type: "long", value: "90"}}, 90],
  ["Quality only", {Quality: {type: "long", value: "90"}}, 90]
] as const;

async function convert(extension: string, options: unknown, route = "command") {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-default-compression/pattern.${extension}`, import.meta.url)));
  const path = `/input.${extension}`, output = "/output/input.pdf";
  const args = ["--headless", "--convert-to", options === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "--outdir", "/output", path];
  let bytes: Uint8Array;
  if (route === "bytes") {
    const files = new Map([[path, input.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get(path), input);
    bytes = files.get(output)!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, path, input);
      let diagnostic = "";
      const io = {stdout: {async write() {}}, stderr: {async write(chunk: Uint8Array) {diagnostic += new TextDecoder().decode(chunk);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, path), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${extension}`, "output"]);
      bytes = await readFuseFile(fs, output);
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
    if (value.kind !== "stream") return false;
    const subtype = dictGet(value.dict, "Subtype");
    return subtype?.kind === "name" && subtype.decoded === "Image";
  });
  assert.ok(stream?.kind === "stream");
  const filter = dictGet(stream.dict, "Filter");
  assert.equal(filter?.kind === "name" ? filter.decoded : undefined, "DCTDecode");
  const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
  assert.deepEqual([image.width, image.height], [64, 40]);
  assert.deepEqual([Math.abs(image.matrix[0]), Math.abs(image.matrix[3])], extension === "odt" ? [47.988, 29.988] : [48, 30]);
  const quantization: number[] = [], jpeg = stream.rawBytes;
  for (let offset = 2; offset < jpeg.length;) {
    assert.equal(jpeg[offset++], 255);
    const marker = jpeg[offset++]!;
    if (marker === 218) break;
    const length = jpeg[offset]! * 256 + jpeg[offset + 1]!;
    assert.ok(length >= 2 && offset + length <= jpeg.length);
    if (marker === 219) quantization.push(...jpeg.slice(offset + 2, offset + length));
    offset += length;
  }
  assert.equal(quantization.length, 130);
  return {quantization, matrix: image.matrix};
}

for (const extension of ["rtf", "docx", "odt"]) it(`uses recorded JPEG quality defaults for ${extension}`, async () => {
  let matrix: readonly number[] | undefined;
  for (const [name, options, quality] of cases) {
    const result = await convert(extension, options);
    assert.deepEqual(result.quantization, reference.quantization[quality], name);
    if (matrix) assert.deepEqual(result.matrix, matrix, name);
    matrix = result.matrix;
  }
});

for (const route of ["file", "bytes"]) it(`uses the JPEG quality default through the ${route} API`, async () => {
  assert.deepEqual((await convert("docx", lossy, route)).quantization, reference.quantization[80]);
  assert.deepEqual((await convert("docx", {}, route)).quantization, reference.quantization[90]);
});
