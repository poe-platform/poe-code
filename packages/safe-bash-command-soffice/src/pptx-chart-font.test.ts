import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

const original = readFileSync(new URL("./fixtures/chart-font-calibri.pptx", import.meta.url));
for (const family of ["Calibri", "Arial"]) for (const [properties, suffix] of [["", "Regular"], ['b="1"', "Bold"], ['i="true"', "Italic"], ['b="true" i="1"', "BoldItalic"]]) {
  it(`retains chart ${family} ${suffix} on ticks, categories and legend`, async () => {
    const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
    function write(node: XmlElement): string {
      if (node.localName === "defRPr") return `<a:defRPr sz="1800" ${properties}><a:latin typeface="${family}"/></a:defRPr>`;
      return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(write).join("")}</${node.name}>`;
    }
    entries.set(path, new TextEncoder().encode(write(parseXml(new TextDecoder().decode(entries.get(path))))));
    const input = createStoredZipArchive(Object.fromEntries(entries)), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/chart.pptx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/chart.pptx"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, stderr);
      const display = PdfDocument.load(await readFuseFile(fs, "/chart.pdf")).getPage(0).evaluateDisplayList();
      const glyphs = display.glyphs;
      const text = glyphs.map(g => g.unicode).join("");
      for (const label of ["A", "B", "First", "Second", "10", "20"]) assert.ok(text.includes(label), text);
      const expected = family === "Calibri" ? `Carlito-${suffix}` : suffix === "Regular" ? "Helvetica" : `Helvetica-${suffix!.replace("Italic", "Oblique")}`;
      assert.ok(glyphs.every(g => g.fontName?.split("+").at(-1) === expected), glyphs.map(g => g.fontName).join(","));
      assert.ok(glyphs.every(g => Math.abs(g.fontSize - 18) < 0.001));
      // Categories are centered at their column-group centers, using the drawn face's advance.
      const categories = glyphs.filter(g => g.unicode === "A" || g.unicode === "B");
      const centers = categories.map(g => g.matrix[4] + g.advanceWidth / 2);
      const bars = display.paths.filter(p => p.fillColor && p.fillColor.b !== p.fillColor.r)
        .flatMap(p => p.segments.filter(s => s.kind === "rect" && s.width !== s.height));
      assert.equal(bars.length, 4);
      for (let category = 0; category < 2; category++) {
        const first = bars[category]!, last = bars[category + 2]!;
        assert.ok(first.kind === "rect" && last.kind === "rect");
        assert.ok(Math.abs(centers[category]! - (first.x + last.x + last.width) / 2) < 0.01, String(centers));
      }
      assert.deepEqual(await readFuseFile(fs, "/chart.pptx"), input);
    } finally { await fs.destroy(); }
  });
}
