import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded LibreOffice WASM (@matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0) first-line offsets in points.
// Explicit-point controls and ODT rereads matched the reference PDF pixels.
const cases = [
  ["", 12], ["0", 12], ["0pt", 0], ["0px", 0], ["0%", 12], ["25%", 12],
  ["18pt", 18], ["-18pt", -18], ["1.23pt", 1.25], ["-1.23pt", -1.25], ["1.25pt", 1.25],
  ["10.5px", 7.5], ["-10.5px", -7.5], ["0.5px", 0], ["-0.5px", 0],
  ["12pt!important;text-indent:24pt", 24], ["12pt!important;text-indent:0pt", 0],
  ["12pt!important;text-indent:0", 12], ["24pt;text-indent:6pt!important", 6], ["24pt;text-indent:6pt", 6]
] as const;

for (const route of ["sync", "async", "command"] as const) for (const mode of ["br", "wrap"] as const) {
  // Exercise the value matrix once; the other public routes cover the regression.
  for (const [value, indent] of route === "sync" ? cases : cases.filter(([value]) => value === "0" || value === "10.5px" || value === "12pt!important;text-indent:24pt")) {
    test(`HTML PDF imports text-indent ${value || "without override"} (${mode}, ${route})`, async () => {
      const text = mode === "br" ? "Alpha<br>Beta" : `Alpha ${Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ")}`;
      const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;";
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p style="${style}">Before</p>` +
        `<p style="${style}margin-left:24pt;text-indent:12pt;${value ? `text-indent:${value};` : ""}">${text}</p>` +
        `<p style="${style}">After</p></body></html>`;
      const input = new TextEncoder().encode(html), files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.html", input);
        const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
        const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
          await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
            signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
            stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
        assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html"), input);
        const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
        const content = lines.map(line => line.map(g => g.unicode).join(""));
        assert.equal(content[0], "Before");
        assert.equal(content.at(-1), "After");
        assert.equal(content.slice(1, -1).map(line => line.trimEnd()).join(" "), text.replaceAll("<br>", " "));
        assert.ok(lines.length >= 4, "target has continuation lines");
        const left = lines[0]![0]!.matrix[4];
        for (const [i, line] of lines.entries()) {
          const expected = i === 0 || i === lines.length - 1 ? 0 : i === 1 ? 24 + indent : 24;
          assert.ok(Math.abs(line[0]!.matrix[4] - left - expected) < 0.01, `${content[i]}: expected relative x ${expected}`);
        }
        assert.deepEqual(parseHtmlBlocks(html).map(block => [block.indent?.left ?? 0, block.indent?.firstLine ?? 0]), [[0, 0], [24, indent], [0, 0]]);
      } finally {await fs.destroy();}
    });
  }
}

test("unitless indentation preserves inheritance without changing margin zero admission", () => {
  for (const value of ["0", "+0", "-0", "0.0", "12", "-12", "0%", "25%", "-25%"]) {
    const blocks = parseHtmlBlocks(`<div style="text-indent:12pt"><p style="margin-left:24pt;margin-left:0;text-indent:${value}">Inherited</p></div>`);
    assert.deepEqual(blocks.map(block => [block.indent?.left ?? 0, block.indent?.firstLine]), [[24, 12]], value);
  }
});

test("pixel text indentation truncates before conversion without changing other CSS lengths", () => {
  for (const value of ["10.5px", "+10.5PX", String.raw`10.5p\78`]) {
    const block = parseHtmlBlocks(`<p style="margin-left:10.5px;line-height:10.5px;text-indent:${value}">Alpha</p>`)[0]!;
    assert.equal(block.indent?.firstLine, 7.5, value);
    assert.equal(block.indent?.left, 7.9, "fractional margins retain twip rounding");
    assert.deepEqual(block.lineSpacing, {line: 150, rule: "atLeast"});
  }
});

test("text indentation uses the last valid declaration without changing other inline priorities", () => {
  for (const value of ["0", "25%", "invalid", "1pt 2pt", "1e999pt", "1e300pt"]) {
    const block = parseHtmlBlocks(`<p style="text-indent:12pt!important;text-indent:${value};color:red!important;color:blue">Alpha</p>`)[0]!;
    assert.equal(block.indent?.firstLine, 12, value);
    assert.equal(block.styles?.[0]?.color, "ff0000", "color retains its existing importance handling");
  }
});
