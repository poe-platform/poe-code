import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  await writeFuseFile(fs, "/input.html", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.html"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
    route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
  assert.equal(Buffer.compare(await readFuseFile(fs, "/input.html"), input), 0);
  assert.deepEqual(files.get("/input.html"), input);
  return PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
}

for (const route of ["command", "file", "async", "sync"] as const) {
  for (const name of ["html-explicit-font", "html-default-font"]) test(`HTML uses Writer page margins for ${name} (${route})`, async () => {
    const input = await readFile(new URL(`./fixtures/html-page-margins/${name}.html`, import.meta.url));
    const reference = PdfDocument.load(await readFile(new URL(`./fixtures/html-page-margins/${name}.reference.pdf`, import.meta.url)));
    const actual = await convert(input, route), page = actual.getPage(0), expected = reference.getPage(0);
    assert.equal(actual.pageCount, 1);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(actual.extractText().trim(), reference.extractText().trim());
    const glyph = page.evaluateDisplayList().glyphs[0]!, control = expected.evaluateDisplayList().glyphs[0]!;
    assert.ok(Math.abs(glyph.matrix[4] - control.matrix[4]) < 0.2, `left: ${glyph.matrix[4]}`);
    // The standard PDF fonts have different ascent metrics from the embedded Writer fonts.
    assert.ok(Math.abs(glyph.baselineY - control.baselineY) < 1, `top: ${page.height - glyph.baselineY}`);
    assert.equal(glyph.fontSize, control.fontSize);
  });

  // Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
  // Arial 12pt controls: Writer HTML has 2cm left and 1cm right margins.
  for (const [length, expected] of [[48, [48]], [49, [49]], [50, [50]], [51, [51]], [52, [52]], [53, [52, 1]], [60, [52, 8]], [100, [52, 48]]] as const) {
    test(`HTML matches Writer wrapping for ${length} wide letters (${route})`, async () => {
      const input = new TextEncoder().encode(`<p style="font-family:Arial;font-size:12pt">${"M".repeat(length)}</p>`);
      const pdf = await convert(input, route), page = pdf.getPage(0);
      assert.equal(pdf.pageCount, 1);
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      const lines = new Map<number, number>();
      for (const glyph of page.evaluateDisplayList().glyphs) {
        assert.equal(glyph.fontSize, 12);
        lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? 0) + 1);
      }
      assert.deepEqual([...lines.values()], expected);
    });
  }

  test(`HTML margins constrain wrapping and every page (${route})`, async () => {
    const input = new TextEncoder().encode('<p style="font-family:Arial;font-size:12pt">' + Array(60).fill("M".repeat(53)).join("<br>") + "</p>");
    const pdf = await convert(input, route);
    assert.ok(pdf.pageCount > 1);
    let count = 0;
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      const lines = new Map<number, number>();
      for (const glyph of glyphs) {
        assert.ok(glyph.matrix[4] >= 56.69 && glyph.matrix[4] + glyph.advanceWidth <= 583.65);
        assert.ok(glyph.baselineY >= 28.35);
        lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? 0) + 1);
      }
      assert.ok(Math.abs(page.height - glyphs[0]!.baselineY - 39.6) < 1);
      assert.ok([...lines.values()].every(length => length <= 52), "fifty-three wide letters must wrap within the HTML margins");
      if (index === 0) {
        const baselines = [...lines.keys()].sort((a, b) => b - a);
        const pitch = baselines[0]! - baselines[1]!;
        // Pagination reserves a full line advance below the next baseline.
        assert.ok(Math.min(...baselines) - 2 * pitch < 28.35, "the page fills to the HTML bottom margin within the line reservation");
      }
      count += glyphs.length;
    }
    assert.equal(count, 3180);
  });
}
