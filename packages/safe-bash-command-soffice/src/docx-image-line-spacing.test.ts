import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";
import references from "./fixtures/docx-image-line-spacing/wasm.json" with {type: "json"};

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2, reporting
// LibreOfficeDev 24.8.8.0.0 / d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// All six inputs inherit 115% line spacing; their Normal font is Arial 8/12/24.
for (const route of ["command", "file"] as const) for (const reference of references) {
  it(`preserves image-only line pitch and following text (${reference.name}, ${route})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-image-line-spacing/${reference.name}.docx`, import.meta.url)));
    const parts = readZipArchiveEntries(input);
    const source = decodePngImage([...parts].find(([name]) => name.startsWith("word/media/") && name.endsWith(".png"))![1]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const stdout = {async write() {}}, errors = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr: errors})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr: errors});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {images, glyphs} = page.evaluateDisplayList();
    assert.equal(images.length, reference.images.length);
    const close = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) <= 0.1, `${label}: ${actual} vs ${expected}`);
    for (const [index, image] of images.entries()) {
      const box = reference.images[index]!;
      assert.deepEqual(image.matrix.slice(0, 5), [144, 0, 0, Math.round(box[3]! - box[1]!), box[0]]);
      assert.deepEqual(image.decodedRgba, source.data);
      close(page.height - image.matrix[5]! - image.matrix[3]!, box[1]!, `image ${index} top`);
      if (index) close(images[index - 1]!.matrix[5]! - image.matrix[5]!, box[1]! - reference.images[index - 1]![1]!, `image ${index} pitch`);
    }
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Before imageAfter image");
    close(page.height - glyphs[0]!.baselineY, reference.before, "preceding baseline");
    close(page.height - glyphs.find(glyph => glyph.unicode === "A")!.baselineY, reference.after, "following baseline");
  });
}
