import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-endnote-origin/positions.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

// Tab controls match the recorded Matbee LibreOffice WASM 2.7.2 note origins.
// positions.json preserves pre-fix body/path/RTL output and adds only the
// independently verified 0.1pt LTR note shift; label advances remain separate.
// Body positions include the completed superscript portion rounding.
// Writer's fntcache.cxx adds one device pixel for LTR frames; its PDF device
// uses 720 DPI. Thus the label and explicit 18pt tab paint at 90.1 and 108.1pt.
// Other controls preserve current layout, including the separate label-advance
// residual and RTL geometry. Body text and separator paths must not move.
for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of route === "sync" || route === "command" ? reference.samples : reference.samples.filter(sample => sample.name === "note-origin-isolated-endnote-arial-tab"))
it(`uses Writer endnote paint origins for ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-endnote-origin/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  const painter = route === "sync" ? "sync" : "retained";
  const glyphs = [...reference.body[painter], ...sample.note[painter]];
  assert.deepEqual(display.paths.map(path => ({segments: path.segments, fillColor: path.fillColor, strokeColor: path.strokeColor, strokeWidth: path.strokeWidth})), sample.paths[painter]);
  assert.equal(display.glyphs.length, glyphs.length);
  for (const [index, glyph] of display.glyphs.entries()) {
    const expected = glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color], expected.properties);
    for (const [axis, value] of glyph.matrix.entries())
      assert.ok(Math.abs(value - expected.matrix[axis]!) < 0.00001, `${glyph.unicode} matrix ${axis}: ${value} != ${expected.matrix[axis]}`);
    if (glyph.unicode.trim() && glyph.unicode !== "\u0000") assert.ok(glyph.outline?.segments.length);
  }
});
