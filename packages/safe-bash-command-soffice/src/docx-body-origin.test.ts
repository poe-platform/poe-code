import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-body-origin/metrics.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM results. The 23 exact
// controls isolate Writer's 720dpi text-device offset. Other controls retain
// their independent alignment/RTL residuals. The mixed-font control includes
// whole-twip portion advances: Arial "Mix" is 3185/2048 * 12pt, rounded
// to 18.65pt before Courier starts at 90 + 18.65 + 0.1pt.
const latinReference = measurements.find(sample => sample.name === "1800-left-base")!.glyphs;
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-body-origin/${name}`, import.meta.url)));
for (const route of ["sync", "file", "async", "command"] as const)
for (const sample of measurements)
if (route === "sync" || route === "file" || sample.name === "1800-left-base")
it(`paints the LTR body origin: ${sample.name} (${route})`, async () => {
  const input = await fixture(`${sample.name}.docx`), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    let stderr = "";
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, ...streams})
      : await createSofficeCommand().execute({...context, ...streams, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs} = page.evaluateDisplayList();
    const expectedGlyphs = sample.glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.length, expectedGlyphs.length);
    for (const [index, expected] of expectedGlyphs.entries()) {
      const glyph = glyphs[index]!;
      assert.equal(glyph.unicode, expected[0]);
      assert.equal(glyph.fontName.replaceAll("-", ""), String(expected[1]).replaceAll("-", ""));
      assert.equal(glyph.fontSize, expected[2]);
      // RTL controls keep their recorded layout origin and its one-device-pixel
      // paint shift. Their Latin glyphs now use the integer advances recorded
      // by the matching LTR control, rather than the old fractional font widths.
      const x = sample.name.startsWith("context-rtl-")
        ? Number(expectedGlyphs[0]![3]) - 0.1 + Number(latinReference[index]![3]) - Number(latinReference[0]![3])
        : Number(expected[3]);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.0001, `${index}: x=${glyph.matrix[4]}, expected ${x}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - Number(expected[4])) < 0.0001, "baseline stays unchanged");
    }
    if (sample.name === "context-highlight") {
      const paths = page.evaluateDisplayList().paths;
      assert.equal(paths.length, 1);
      const rect = paths[0]!.segments[0]!;
      assert.equal(rect.kind, "rect");
      if (rect.kind !== "rect") throw new Error("expected highlight rectangle");
      assert.equal(rect.x, 90); assert.equal(rect.y, 706.25); assert.equal(rect.height, 13.75);
      // Inclusive bounds align inward on Writer's 720-DPI paint grid.
      assert.ok(Math.abs(rect.width - 49.95) < 0.000001);
    }
  } finally { await fs.destroy(); }
});
