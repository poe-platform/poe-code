import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-retained-link-ownership.json" with {type: "json"};

// Exact OOXML sources and full hyperlink labels qualified against LibreOffice
// WASM 24.8.8 (Matbee 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
// Annotation fragmentation is independent: check ownership, not object counts.
for (const route of ["command", "sync"] as const) for (const expected of reference)
it(`preserves the complete recorded hyperlink label (${expected.id}, ${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive(Object.fromEntries(Object.entries(expected.parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
    const original = input.slice(), files = new Map([["/input.docx", input]]);
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, expected.pages);
    let text = "", linked = "";
    for (const page of pdf.getPages()) {
      const display = page.evaluateDisplayList();
      assert.ok(display.annotations.every(annotation => annotation.uri === expected.uri));
      for (const glyph of display.glyphs) {
        text += glyph.unicode;
        const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
        if (display.annotations.some(annotation => x > annotation.rect[0] && x < annotation.rect[2]
          && y > annotation.rect[1] && y < annotation.rect[3])) linked += glyph.unicode;
      }
    }
    assert.equal(text.replaceAll(" ", ""), expected.text.replaceAll(" ", ""));
    assert.equal(linked.replaceAll(" ", ""), expected.label.replaceAll(" ", ""), "complete label linked; surrounding text excluded");
  } finally {await fs.destroy();}
});
