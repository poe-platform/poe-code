import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

async function fixture(shape: string, style: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/odp-default-graphic-fill/${shape}-${style}.odp`, import.meta.url)));
}
async function convert(input: Uint8Array, notes: boolean, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const format = notes ? 'pdf:impress_pdf_Export:{"ExportNotesPages":{"type":"boolean","value":"true"},"ExportOnlyNotesPages":{"type":"boolean","value":"true"}}' : "pdf";
    const args = ["--headless", "--convert-to", format, "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0 (@matbee/libreoffice-converter 2.7.2)
// fills omitted/empty graphic styles with RGB(114,159,207), preserving red/none.
for (const shape of ["frame", "rect", "ellipse", "notes-frame"]) {
  for (const route of ["command", "file"] as const) {
    for (const style of ["omitted", "empty-style", "none", "red"]) {
      it(`resolves ${shape} ${style} fill through the ${route} route`, async () => {
        const notes = shape === "notes-frame";
        const pdf = await convert(await fixture(shape, style), notes, route);
        assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [notes ? [612, 792] : [720, 540]]);
        assert.equal(pdf.extractText().trim(), shape.endsWith("frame") ? "MARKER" : "");
        const display = pdf.getPage(0).evaluateDisplayList();
        const filled = display.paths.filter(path => path.fillColor);
        assert.equal(filled.length, style === "none" ? 0 : 1);
        if (style === "none") return;
        const path = filled[0]!;
        const color = path.fillColor!;
        assert.deepEqual([color.r, color.g, color.b].map(channel => Math.round(channel * 255)), style === "red" ? [255, 0, 0] : [114, 159, 207]);
        assert.equal(path.fillAlpha, 1);
        if (shape === "ellipse") {
          assert.equal(path.segments.filter(segment => segment.kind === "cubic").length, 4);
          assert.deepEqual(path.segments[0], {kind: "move", x: 144, y: 396});
        } else {
          assert.deepEqual(path.segments, [{kind: "rect", x: 72, y: notes ? 648 : 396, width: 144, height: 72}]);
        }
        if (shape.endsWith("frame") && style !== "red")
          assert.ok(display.glyphs.every(glyph => glyph.color.r === 0 && glyph.color.g === 0 && glyph.color.b === 0));
      });
    }
  }
  // These authored defaults are supported independently of the WASM oracle.
  for (const [style, properties, expected] of [
    ["omitted", 'draw:fill="solid" draw:fill-color="#00ff00"', {r: 0, g: 1, b: 0}],
    ["empty-style", 'draw:fill="solid" draw:fill-color="#00ff00"', {r: 0, g: 1, b: 0}],
    ["red", 'draw:fill="solid" draw:fill-color="#00ff00"', {r: 1, g: 0, b: 0}],
    ["none", 'draw:fill="solid" draw:fill-color="#00ff00"', undefined],
    ["empty-style", 'draw:fill="none"', undefined],
    ["empty-style", 'draw:fill-color="#00ff00"', {r: 0, g: 1, b: 0}]
  ] as const) {
    it(`preserves ${shape} ${style} author paint over fallback with default ${properties}`, async () => {
      const entries = readZipArchiveEntries(await fixture(shape, style));
      const styles = new TextDecoder().decode(entries.get("styles.xml"));
      entries.set("styles.xml", new TextEncoder().encode(styles.replace("<office:styles/>", `<office:styles><style:default-style style:family="graphic"><style:graphic-properties ${properties}/></style:default-style></office:styles>`)));
      const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)), shape === "notes-frame", "command");
      const paths = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
      assert.equal(paths.length, expected ? 1 : 0);
      assert.deepEqual(paths[0]?.fillColor, expected);
    });
  }
}
