import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const fixture = '<!DOCTYPE html><html><body><p style="text-align:center">Centered marker</p></body></html>';

for (const route of ["command", "async", "sync"] as const) {
  test(`HTML PDF aligns centered, right, reset and wrapped lines (${route})`, async () => {
    const input = new TextEncoder().encode(fixture + '<div style="text-align:center"><p>Inherited</p>' +
      '<p style="text-align:left">Left reset</p><p style="text-align:right">Right<br>Second right line</p></div>' +
      '<p>Default reset</p><p style="text-align:center">First centered line<br>Short</p>' +
      `<p style="text-align:center">${Array(35).fill("wrapping").join(" ")}</p>`);
    const files = new Map([["/html-center.html", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/html-center.html", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/html-center.html"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
      await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "command" ? await readFuseFile(fs, "/html-center.html") : files.get("/html-center.html"), input);
    const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/output/html-center.pdf") : files.get("/output/html-center.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines = new Map<number, (typeof glyphs)[number][]>();
    for (const glyph of glyphs) {
      if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
      lines.get(glyph.baselineY)!.push(glyph);
    }
    const text = [...lines.values()].map(line => line.map(g => g.unicode).join(""));
    assert.deepEqual(text.slice(0, 8), ["Centered marker", "Inherited", "Left reset", "Right", "Second right line", "Default reset", "First centered line", "Short"]);
    assert.ok(text.length > 9, "long paragraph wraps into multiple lines");
    assert.equal(text.slice(8).join(" "), Array(35).fill("wrapping").join(" "));
    for (const [index, line] of [...lines.values()].entries()) {
      const left = Math.min(...line.map(g => g.bbox[0])) - 0.1, right = Math.max(...line.map(g => g.bbox[2])) - 0.1;
      const actual = index === 2 || index === 5 ? left : index === 3 || index === 4 ? right : (left + right) / 2;
      const expected = index === 2 || index === 5 ? 56.7 : index === 3 || index === 4 ? 583.65 : 320.175;
      assert.ok(Math.abs(actual - expected) < 0.06, `${text[index]}: expected ${expected} within one inclusive twip, got ${actual}`);
      assert.ok(left >= 56.69 && right <= 583.71, "line stays within the inclusive content rectangle");
    }
  });
}

test("HTML alignment inherits through blocks and restores the containing paragraph", () => {
  assert.equal(parseHtmlBlocks('<body style="text-align:center">Body text</body>')[0]?.alignment, "center");
  const blocks = parseHtmlBlocks('<div style="text-align:center">Before<p style="text-align:right">Right</p>After' +
    '<p style="text-align:left">Left <span style="text-align:center">inline</span></p><pre>Pre\nformatted</pre></div><p>Default</p>');
  assert.deepEqual(blocks.map(block => [block.text, block.alignment]), [
    ["Before", "center"], ["Right", "right"], ["After", "center"], ["Left inline", undefined], ["Pre", "center"], ["formatted", "center"], ["Default", undefined]
  ]);
});

test("HTML alignment applies valid CSS declarations in order regardless of importance", () => {
  for (const style of ["text-align:right; text-align:center", "TEXT-ALIGN: /* comment */ CENTER", "text-align:right!important; text-align:center",
    "text-align:right!important; text-align:center!important", "text-align:center; text-align:invalid", "text-align:center; text-align:left extra",
    "text-align:center!important; text-align:invalid", "text-align:center!important; text-align:left extra",
    "text-align:invalid!important; text-align:center",
    "background-image:url('text-align:right;'); text-align:center"]) {
    assert.equal(parseHtmlBlocks(`<p style="${style}">Centered</p>`)[0]?.alignment, "center", style);
  }
  assert.equal(parseHtmlBlocks('<div style="text-align:right"><p style="text-align:invalid">Inherited</p></div>')[0]?.alignment, "right");
  assert.equal(parseHtmlBlocks('<div style="text-align:right"><p style="text-align:center!important;text-align:left">Reset</p></div>')[0]?.alignment, undefined);
  const block = parseHtmlBlocks('<p style="color:red!important;color:blue;text-align:center!important;text-align:right">Right red</p>')[0]!;
  assert.equal(block.alignment, "right");
  assert.equal(block.styles?.[0]?.color, "ff0000", "other properties retain their importance rules");
});

for (const failure of ["input limit", "output limit", "cancel"] as const) {
  test(`aligned HTML preserves source and previous output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new TextEncoder().encode(fixture), previous = new TextEncoder().encode("previous PDF");
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel HTML PDF");
    const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
    await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: { async write() { if (failure === "cancel") controller.abort(reason); } }, stderr: { async write() {} } }),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  });
}

test("HTML justify inherits, follows declaration order and allows a left reset", () => {
  const blocks = parseHtmlBlocks('<div style="text-align:justify"><p>Inherited</p>' +
    '<p style="text-align:left">Reset</p><p style="text-align:justify!important;text-align:right">Important</p></div>');
  assert.deepEqual(blocks.map(block => block.alignment), ["both", undefined, "right"]);
});

for (const route of ["command", "sync"] as const)
for (const words of [Array(28).fill("Alpha").join(" "), Array(6).fill("Alpha Beta Gamma Delta").join(" "), "Alpha Beta<br>Gamma Delta", "Alpha Beta"]) {
  test(`HTML PDF justifies word gaps without changing glyphs or final lines (${route}): ${words.slice(0, 24)}`, async () => {
    const outputs = [];
    for (const alignment of ["left", "justify"]) {
      const input = new TextEncoder().encode(`<p style="font-family:Arial;font-size:12pt;text-align:${alignment};margin:0">${words}</p>`);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.html", input);
      const files = new Map([["/input.html", input]]), args = ["--convert-to", "pdf", "/input.html"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(route === "sync" ? files.get("/input.html") : await readFuseFile(fs, "/input.html"), input);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = new Map<number, (typeof glyphs)[number][]>();
      for (const glyph of glyphs) {
        assert.equal(glyph.fontSize, 12);
        if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
        lines.get(glyph.baselineY)!.push(glyph);
      }
      for (const [index, baseline] of [...lines.keys()].entries()) {
        assert.ok(Math.abs(pdf.getPage(0).height - baseline - (39.6 + index * 15.85)) < 0.02);
      }
      outputs.push([...lines.values()]);
      await fs.destroy();
    }
    const [left, justified] = outputs;
    assert.equal(justified!.length, words === "Alpha Beta" ? 1 : 2);
    // Left layout retains the wrap separator; justification consumes it.
    assert.deepEqual(justified!.map(line => line.filter(g => g.unicode !== " ").map(g => [g.unicode, g.baselineY, Number((g.bbox[2] - g.bbox[0]).toFixed(6))])),
      left!.map(line => line.filter(g => g.unicode !== " ").map(g => [g.unicode, g.baselineY, Number((g.bbox[2] - g.bbox[0]).toFixed(6))])));
    assert.deepEqual(justified!.at(-1)!.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix, g.bbox, g.baselineY, g.advanceWidth, g.color]),
      left!.at(-1)!.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix, g.bbox, g.baselineY, g.advanceWidth, g.color]), "final or single line paint is unchanged");
    if (justified!.length === 1) return;
    const first = justified![0]!;
    assert.ok(first.at(-1)!.bbox[2] > left![0]!.filter(g => g.unicode !== " ").at(-1)!.bbox[2], "non-final text expands, including a manual break");
    assert.ok(first.at(-1)!.bbox[2] - 0.1 <= 583.66, "rounded spacing stays within the logical content width");
    const origins = first.filter((g, i) => g.unicode !== " " && (i === 0 || first[i - 1]!.unicode === " ")).map(g => g.bbox[0]);
    const control = left![0]!.filter((g, i, line) => g.unicode !== " " && (i === 0 || line[i - 1]!.unicode === " ")).map(g => g.bbox[0]);
    if (words.includes("<br>")) return;
    assert.equal(origins.length, 15);
    // Recorded LibreOffice 24.8 WASM origins from the supplied Arial 12pt controls.
    // Separate ordinary font-advance residuals from the spacing adjustment.
    // The full line stays within the measured font residual plus one twip.
    const reference = words.startsWith("Alpha Alpha") ? [552.22, 532.744] : [539.968, 536.632];
    assert.ok(Math.abs(origins.at(-1)! - reference[0]!) < 0.35);
    assert.ok(Math.abs(control.at(-1)! - reference[1]!) < 0.3);
    assert.ok(Math.abs((origins.at(-1)! - control.at(-1)!) - (reference[0]! - reference[1]!)) < 0.35);
    const added = origins.map((x, i) => x - control[i]!);
    for (let i = 1; i < added.length; i++) assert.ok(Math.abs(added[i]! - i * added[1]!) < 0.001, "only word gaps expand uniformly");
  });
}
