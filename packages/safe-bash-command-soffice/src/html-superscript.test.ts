import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

// LibreOffice 24.8 WASM: Arial 12pt -> superscript 9.6pt, baseline raised 4.55pt.
const fixture = '<!DOCTYPE html><html><body style="font-family:Arial;font-size:12pt"><p>Area: m<sup>2</sup></p></body></html>';

for (const route of ["command", "async", "sync"] as const) {
  for (const wrapped of [false, true]) {
    test(`HTML superscripts retain size, rise, run order and normal style (${route}, wrapped=${wrapped})`, async () => {
      const expression = 'm<sup>2</sup>n<sup><span>3</span></sup>x';
      const html = wrapped ? `<p style="font-size:12pt">${Array(24).fill(expression).join(" ")}</p>` : fixture + `<p style="font-size:12pt">${expression}</p><p style="font-size:11pt">a<sup>2</sup>b</p>`;
      const input = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem(), files = new Map([["/sup.html", input]]);
      await writeFuseFile(fs, "/sup.html", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/sup.html"];
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
        await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/output/sup.pdf") : files.get("/output/sup.pdf")!);
      const glyphs = Array.from({ length: pdf.pageCount }, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs).flat().filter(g => g.unicode.trim());
      assert.equal(glyphs.map(g => g.unicode).join(""), wrapped ? "m2n3x".repeat(24) : "Area:m2m2n3xa2b");
      for (const [index, glyph] of glyphs.entries()) {
        const normalSize = !wrapped && index >= glyphs.length - 3 ? 11 : 12;
        if (glyph.unicode === "2" || glyph.unicode === "3") {
          const before = glyphs[index - 1]!;
          assert.ok(Math.abs(glyph.fontSize - normalSize * 0.8) < 0.001, `superscript size: ${glyph.fontSize}`);
          assert.ok(Math.abs(glyph.baselineY - before.baselineY - (normalSize === 12 ? 4.55 : 4.15)) < 0.001, "superscript rise");
          assert.ok(glyph.matrix[4] >= before.matrix[4], "exponent follows its base");
          const after = glyphs[index + 1];
          if (after && ["n", "x", "b"].includes(after.unicode)) assert.equal(after.baselineY, before.baselineY, "closing sup restores the baseline");
        } else assert.equal(glyph.fontSize, normalSize, "normal text keeps its size");
      }
      if (wrapped) {
        assert.ok(new Set(glyphs.filter(g => g.unicode === "m").map(g => g.baselineY)).size > 1, "expressions wrap");
        assert.ok(glyphs.every(g => g.bbox[0] >= 56.7 && g.bbox[2] <= 583.652), "wrapped glyphs fit the page");
      }
      assert.deepEqual(await readFuseFile(fs, "/sup.html"), input);
      assert.deepEqual(files.get("/sup.html"), input);
    });
  }
}

test("HTML superscript boundaries survive whitespace normalization and inherited color", () => {
  const [block] = parseHtmlBlocks('<p style="font-size:12pt;color:#f00">  m<sup> 2 <span> + 3 </span></sup> n<sup>4</sup> x </p>');
  assert.equal(block!.text, "m 2 + 3 n4 x");
  assert.deepEqual(block!.styles?.map(style => [block!.text!.slice(style.start, style.end), style.size, style.color]),
    [["m", 12, "ff0000"], [" 2 + 3 ", 9.6, "ff0000"], ["n", 12, "ff0000"], ["4", 9.6, "ff0000"], [" x", 12, "ff0000"]]);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) {
  test(`superscript conversion preserves source and existing output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new TextEncoder().encode(fixture), previous = new TextEncoder().encode("previous PDF");
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel HTML superscript");
    const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
    await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() { if (failure === "cancellation") controller.abort(reason); } }, stderr: { async write() {} } }),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  });
}
