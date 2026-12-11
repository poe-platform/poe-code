import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, dictGet, resolvePageFonts } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

for (const text of ["Wi.i WWii", "# Plain text", "café Ω Привет", "café Ω مرحبا"]) {
  test(`TXT defaults to 10pt monospace with selectable Unicode: ${text}`, async () => {
    const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(text + "\n");
    await writeFuseFile(fs, "/input.txt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.txt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.extractPages({mode: "raw"}).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))).join("\n").trim(), text);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.every(g => g.fontSize === 10));
    assert.ok(glyphs.every(g => g.fontName === "Courier" || g.fontName.includes("Mono")), JSON.stringify(glyphs.map(g => g.fontName)));
    const resources = pdf.cos.resolve(dictGet(pdf.getPage(0).pageDict, "Resources"));
    const fonts = resolvePageFonts(pdf.cos, resources?.kind === "dict" ? resources : undefined);
    for (const glyph of glyphs) {
      assert.ok(Math.abs(glyph.advanceWidth - 6) < 0.03, `${glyph.unicode}: ${glyph.advanceWidth}`);
      if (glyph.unicode.trim() && glyph.unicode.codePointAt(0)! > 255) assert.ok(glyph.outline || [...fonts.values()].some(font => font.embeddedTrueType?.getGlyphOutline(glyph.unicode.codePointAt(0)!).length));
    }
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), input);
  });
}

for (const mode of ["sync", "async"] as const) test(`TXT byte API uses the same default font (${mode})`, async () => {
  const { runSofficeCli, runSofficeCliSync } = await import("./index.js");
  const input = new TextEncoder().encode("# Wi.i Ω\n"), files = new Map([["/input.txt", input]]);
  const args = ["--convert-to", "pdf", "/input.txt"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "# Wi.i Ω");
  assert.ok(glyphs.every(g => g.fontSize === 10 && (g.fontName === "Courier" || g.fontName.includes("Mono"))));
  assert.deepEqual(files.get("/input.txt"), input);
});
