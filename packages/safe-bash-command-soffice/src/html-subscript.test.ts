import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const fixture = '<!DOCTYPE html><html><body style="font-family:Arial;font-size:12pt"><p>Water: H<sub>2</sub>O</p></body></html>';

for (const route of ["command", "async", "sync"] as const) {
  for (const [name, html, expected] of [
    ["reported formula", fixture, "Water: H2O"],
    ["two subscripts and neighboring superscript", '<p style="font-size:12pt"> H<sub><span>2</span></sub>O  CO<sub>2</sub>  x<sup>3</sup> End </p>', "H2O CO2 x3 End"],
    ["wrapped formulas", `<p style="font-size:12pt">${Array(40).fill('H<sub>2</sub>O').join(" ")} End</p>`, `${Array(40).fill("H2O").join(" ")} End`]
  ] as const) test(`HTML PDF preserves ${name} (${route})`, async () => {
    const input = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem(), files = new Map([["/sub.html", input]]);
    await writeFuseFile(fs, "/sub.html", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/sub.html"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
      await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/output/sub.pdf") : files.get("/output/sub.pdf")!);
    const glyphs = Array.from({ length: pdf.pageCount }, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs).flat().filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.split(" ").join(""));
    for (const [index, glyph] of glyphs.entries()) {
      if (glyph.unicode === "2") {
        assert.ok(Math.abs(glyph.fontSize - 9.6) < 0.001, "subscript uses the reference 80% size");
        assert.ok(Math.abs(glyphs[index - 1]!.baselineY - glyph.baselineY - 1.1) < 0.05, "subscript is lowered by the reference 1.1pt");
      } else if (glyph.unicode === "3") {
        assert.ok(Math.abs(glyph.fontSize - 9.6) < 0.001);
        assert.ok(glyph.baselineY > glyphs[index - 1]!.baselineY);
      } else {
        assert.equal(glyph.fontSize, 12, "normal font size is restored");
        if (glyph.unicode === "O" && glyphs[index - 1]?.unicode === "2") assert.equal(glyph.baselineY, glyphs[index - 2]!.baselineY, "normal baseline is restored");
      }
    }
    if (name === "wrapped formulas") {
      assert.ok(new Set(glyphs.filter(g => g.unicode === "H").map(g => g.baselineY)).size > 1, "formulas wrap");
      assert.ok(glyphs.every(g => g.bbox[0] >= 56.7 && g.bbox[2] <= 583.652), "all characters fit the content width");
    }
    assert.deepEqual(await readFuseFile(fs, "/sub.html"), input);
    assert.deepEqual(files.get("/sub.html"), input);
  });
}

test("HTML subscript styles survive whitespace, entities, line breaks and list markers", () => {
  const [block] = parseHtmlBlocks('<ol><li style="font-size:12pt"> H<sub> 2 <span> &amp; 3 </span><br> 4 </sub>O <sub>5</sub><sup>6</sup> End </li></ol>');
  assert.equal(block!.text, "1. H 2 & 3\n4 O 56 End");
  assert.deepEqual(block!.styles?.map(style => [block!.text!.slice(style.start, style.end), style.size, style.baselineRise]), [
    ["1. ", undefined, undefined], ["H", 12, undefined], [" 2 & 3\n4 ", 9.6, -1.1], ["O ", 12, undefined],
    ["5", 9.6, -1.1], ["6", 9.6, 4.55], [" End", 12, undefined]
  ]);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) {
  test(`subscript HTML preserves source and existing output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new TextEncoder().encode(fixture), previous = new TextEncoder().encode("previous PDF");
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel subscript HTML");
    const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
    await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() { if (failure === "cancellation") controller.abort(reason); } }, stderr: { async write() {} } }),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  });
}
