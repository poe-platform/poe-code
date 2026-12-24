import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import samples from "./fixtures/html-address-italic.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, pinned fonts and wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Source archive SHA-256:
// 17fbb1702d988851ba643b9873c35ec40710133ec5281bac07598a3dee416267.
// Compare posture and family, allowing the renderer's standard serif aliases.
const serifFonts = new Map([["Times-Roman", "LiberationSerif"], ["Times-Italic", "LiberationSerif-Italic"]]);
for (const sample of samples) {
  const formats = sample.name === "span-normal" || sample.name === "normal" ? ["pdf", "docx", "odt"] : ["pdf"];
  for (const format of formats) test(`HTML address italic ${sample.name} through ${format}`, async () => {
    assert.equal(createHash("sha256").update(sample.html).digest("hex"), sample.inputSha256);
    const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
    try {
      await writeFuseFile(fs, "/input.html", input);
      const conversions = [["/input.html", format]];
      if (format !== "pdf") conversions.push([`/output/input.${format}`, "pdf"]);
      for (const [source, target] of conversions) {
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", target!, "--outdir", "/output", source!]),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
        assert.equal(result.exitCode, 0);
      }
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.deepEqual(glyphs.map(glyph => ({
        text: glyph.unicode, italic: glyph.fontName.endsWith("Italic") || glyph.fontName.endsWith("Oblique")
      })), sample.runs.flatMap(run => [...run.text].map(text => ({text, italic: run.font.endsWith("Italic")}))));
      if (format === "pdf") assert.deepEqual(glyphs.map(glyph => serifFonts.get(glyph.fontName) ?? glyph.fontName),
        sample.runs.flatMap(run => [...run.text].map(() => run.font)));
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    } finally {await fs.destroy();}
  });
}
