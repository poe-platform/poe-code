import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded LibreOffice WASM 24.8 controls: top-down first baseline and pitch in points.
for (const route of ["command", "sync"] as const) {
  for (const [height, first, pitch] of [["normal", 39.55, 15.85], ["24pt", 49.75, 24], ["2", 39.55, 27.6], ["200%", 39.55, 27.6]] as const) {
    test(`HTML line-height ${height} preserves first baseline and every gap (${route})`, async () => {
      const input = new TextEncoder().encode(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p style="font-size:12pt;line-height:${height}">Alpha<br>Beta<br>Gamma${"<br>Delta".repeat(17)}</p></body></html>`);
      const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
      await writeFuseFile(fs, "/input.html", input);
      const args = ["--headless", "--convert-to", "pdf", "/input.html"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0).evaluateDisplayList();
      const baselines = [...new Set(page.glyphs.map(g => page.height - g.baselineY))];
      assert.equal(baselines.length, 20);
      baselines.forEach((baseline, index) => assert.ok(Math.abs(baseline - first - index * pitch) < 0.001, `${index}: ${baseline}`));
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      assert.deepEqual(files.get("/input.html"), input);
    });
  }
}

test("HTML line-height lengths are minimum heights that grow for taller inline text", () => {
  const baselines = (height: string) => {
    const files = new Map([["/input.html", new TextEncoder().encode(`<p style="line-height:${height}">A<span style="font-size:36pt">B</span><br>C<span style="font-size:36pt">D</span></p>`)]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    return [...new Set(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY))];
  };
  const minimum = baselines("24pt"), natural = baselines("1");
  assert.deepEqual(minimum, natural);
  assert.ok(minimum[0]! - minimum[1]! > 24);
});

test("HTML line-height retains CSS units, precedence, defaults and independent margins", () => {
  for (const value of ["24pt", "32px", "0.333333333in", "0.846666667cm", "8.466666667mm"]) {
    assert.deepEqual(parseHtmlBlocks(`<p style="line-height:${value}">A</p>`)[0]!.lineSpacing, {line: 480, rule: "atLeast"});
  }
  assert.deepEqual(parseHtmlBlocks('<p style="line-height:2!important;line-height:24pt">A</p>')[0]!.lineSpacing, {line: 480, rule: "atLeast"});
  for (const style of ["line-height:24pt;line-height:200%", "LINE-HEIGHT:/* comment */2", "line-height:2;line-height:invalid", "line-height:1!important;line-height:2!important"]) {
    assert.deepEqual(parseHtmlBlocks(`<p style="${style};margin:2pt 0 6pt">A</p>`)[0]!.lineSpacing, {line: 480, rule: "auto"});
  }
  for (const value of ["normal", "-1", "-24pt", "1e999", "1e999pt", "2 3", "invalid"]) {
    const [block] = parseHtmlBlocks(`<p style="line-height:${value};margin:2pt 0 6pt">A</p>`);
    assert.deepEqual(block!.lineSpacing, {line: 276, rule: "auto"});
    assert.equal(block!.spaceBefore, 2);
    assert.equal(block!.spaceAfter, 6);
  }
  assert.deepEqual(parseHtmlBlocks('<p style="line-height:2;line-height:normal">A</p>')[0]!.lineSpacing, {line: 480, rule: "auto"});
});
