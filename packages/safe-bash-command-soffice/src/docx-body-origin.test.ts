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
// their independent alignment/RTL/mixed-font residuals from before this fix.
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
    // Buffered text retains the authored inter-run space; the retained route
    // already omitted it in the recorded control. Keep both contracts unchanged.
    const expectedGlyphs = sample.name === "context-mixed-font" && (route === "sync" || route === "async")
      ? [["M", "LiberationSans", 12, 90.1, 83.25], ["i", "LiberationSans", 12, 100.096, 83.25], ["x", "LiberationSans", 12, 102.76, 83.25], [" ", "LiberationSans", 12, 108.76, 83.25],
        ...["A", "b", "1", "2"].map((char, i) => [char, "LiberationMono", 12, 112.096094 + i * 7.2, 83.25])]
      : sample.glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.length, expectedGlyphs.length);
    for (const [index, expected] of expectedGlyphs.entries()) {
      const glyph = glyphs[index]!;
      assert.equal(glyph.unicode, expected[0]);
      assert.equal(glyph.fontName.replaceAll("-", ""), String(expected[1]).replaceAll("-", ""));
      assert.equal(glyph.fontSize, expected[2]);
      assert.ok(Math.abs(glyph.matrix[4] - Number(expected[3])) < 0.0001, `${index}: x=${glyph.matrix[4]}, expected ${expected[3]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - Number(expected[4])) < 0.0001, "baseline stays unchanged");
    }
    if (sample.name === "context-highlight") {
      const paths = page.evaluateDisplayList().paths;
      assert.equal(paths.length, 1);
      const rect = paths[0]!.segments[0]!;
      assert.equal(rect.kind, "rect");
      if (rect.kind !== "rect") throw new Error("expected highlight rectangle");
      assert.equal(rect.x, 90); assert.equal(rect.y, 706.25); assert.equal(rect.height, 13.75);
      // The pre-fix full-precision layout width has its own WASM residual.
      assert.ok(Math.abs(rect.width - 50.021484375) < 0.000001);
    }
  } finally { await fs.destroy(); }
});
