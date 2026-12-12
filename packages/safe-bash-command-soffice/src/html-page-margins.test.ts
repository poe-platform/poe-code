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

for (const [route, reference] of [["file", "command"], ["async", "sync"]] as const) {
  test(`preserves HTML page margins through the ${route} wrapper`, async () => {
    const input = new TextEncoder().encode(`<p style="font-family:Arial;font-size:12pt">${Array(47).fill("M").join("<br>")}</p>`);
    const actual = await convert(input, route), expected = await convert(input, reference);
    assert.equal(actual.pageCount, 2);
    assert.equal(expected.pageCount, 2);
    for (let page = 0; page < actual.pageCount; page++) {
      assert.deepEqual(actual.getPage(page).evaluateDisplayList(), expected.getPage(page).evaluateDisplayList());
    }
  });
}

for (const route of ["command", "sync"] as const) {
  // Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2:
  // html-pagefit-45/46/47/48 and html-margin-stress-40 (60 lines).
  for (const [count, distribution] of [[45, [45]], [46, [46]], [47, [46, 1]], [48, [46, 2]], [60, [46, 14]]] as const) {
    test(`HTML fits the final printable line for ${count} lines (${route})`, async () => {
      const line = "M".repeat(40);
      const input = new TextEncoder().encode(`<p style="font-family:Arial;font-size:12pt">${Array(count).fill(line).join("<br>")}</p>`);
      const pdf = await convert(input, route);
      assert.equal(pdf.pageCount, distribution.length);
      for (const [index, expected] of distribution.entries()) {
        const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
        assert.deepEqual([page.width, page.height], [612, 792]);
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), line.repeat(expected));
        const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
        assert.equal(baselines.length, expected);
        for (const [row, baseline] of baselines.entries()) {
          assert.ok(Math.abs(page.height - baseline - (39.6 + row * 15.85)) < 0.1);
          assert.ok(baseline - 3 >= 28.35, "the line descent fits inside the bottom margin");
        }
        assert.ok(glyphs.every(glyph => glyph.fontSize === 12 && glyph.matrix[4] >= 56.69));
      }
    });
  }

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
        assert.ok(Math.min(...baselines) - pitch < 28.35, "only a genuinely overflowing line moves to the next page");
      }
      count += glyphs.length;
    }
    assert.equal(count, 3180);
  });
}
