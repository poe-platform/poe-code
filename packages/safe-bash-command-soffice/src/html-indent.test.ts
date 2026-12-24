import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

for (const route of ["command", "async", "sync"] as const) {
  for (const [name, style, first, continuation] of [
    ["plain", "", 0, 0],
    ["first line", "text-indent:18pt", 18, 0],
    ["hanging", "margin-left:36pt;text-indent:-18pt", 18, 36],
    ["margin shorthand", "margin:0 0 0 36pt;text-indent:-18pt", 18, 36],
  ] as const) test(`HTML PDF ${name} indentation applies only to the first line (${route})`, async () => {
    // Recorded LibreOffice WASM offsets from the plain paragraph: Alpha +18pt,
    // Beta +0pt (first-line) / +36pt (hanging), After +0pt.
    const wrapped = Array(40).fill("wrapping").join(" ");
    const input = new TextEncoder().encode(`<p style="${style}">Alpha<br>Beta</p>` +
      `<p style="${style}">${wrapped}</p><p style="${style};text-indent:0pt">Reset<br>Again</p><p>After</p>`);
    const files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.html", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.html"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html"), input);
    const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    const text = lines.map(line => line.map(g => g.unicode).join(""));
    assert.deepEqual(text.slice(0, 2), ["Alpha", "Beta"]);
    assert.ok(lines.length > 6, "paragraph wraps automatically");
    assert.equal(text.slice(2, -3).map(line => line.trimEnd()).join(" "), wrapped);
    assert.deepEqual(text.slice(-3), ["Reset", "Again", "After"]);
    for (const [index, line] of lines.entries()) {
      const offset = index === lines.length - 1 ? 0 : index === 0 || index === 2 ? first : continuation;
      assert.ok(Math.abs(line[0]!.matrix[4] - 56.8 - offset) < 0.02, `${text[index]}: expected offset ${offset}, got ${line[0]!.matrix[4] - 56.8}`);
      assert.ok(line.at(-1)!.bbox[2] - 0.1 <= 583.67, "wrapping accounts for the line's indentation before the paint offset");
    }
  });
}

test("HTML text indentation inherits, resets to zero, and leaves inline spans and following paragraphs independent", () => {
  const blocks = parseHtmlBlocks('<div style="text-indent:18pt">Before<p>Inherited</p>' +
    '<p style="margin-left:36pt;text-indent:0pt">Reset<span style="text-indent:90pt"> inline</span><br>Again</p>' +
    'After</div><p>Default</p>');
  assert.deepEqual(blocks.map(block => [block.text, block.indent?.left ?? 0, block.indent?.firstLine ?? 0]), [
    ["Before", 0, 18], ["Inherited", 0, 18], ["Reset inline\nAgain", 36, 0], ["After", 0, 18], ["Default", 0, 0]
  ]);
});

test("HTML indentation honors signed CSS lengths, declaration precedence and valid zero resets", () => {
  for (const value of ["-72pt", "-96px", "-1in", "-2.54cm", "-25.4mm"]) {
    assert.equal(parseHtmlBlocks(`<p style="text-indent:${value}">A</p>`)[0]!.indent?.firstLine, -72, value);
  }
  for (const style of ["text-indent:18pt!important;text-indent:0", "text-indent:0;text-indent:18pt",
    "TEXT-INDENT: /*comment*/ +18PT", "text-indent:18pt;text-indent:invalid", "text-indent:18pt;text-indent:1pt 2pt",
    "text-indent:18pt;text-indent:1e999pt", "text-indent:18pt;text-indent:1e300pt"]) {
    assert.equal(parseHtmlBlocks(`<p style="${style}">A</p>`)[0]!.indent?.firstLine, 18, style);
  }
  for (const style of ["margin-left:36pt!important;margin:0", "margin:0 36pt", "margin-left:0;margin:0 0 0 36pt",
    "margin:0!important;margin-left:36pt!important"]) {
    assert.equal(parseHtmlBlocks(`<p style="${style};text-indent:-18pt">A</p>`)[0]!.indent?.left, 36, style);
  }
});
