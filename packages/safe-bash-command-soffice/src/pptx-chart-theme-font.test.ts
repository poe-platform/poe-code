import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/chart-font-calibri.pptx", import.meta.url));
// Advances from the supplied LibreOffice WASM PDFs at 18pt (Carlito,
// Liberation Sans and Liberation Serif). Layout and tick selection are separate.
const controls = [
  {minor: "Calibri", face: "Carlito-Regular", widths: [10.404, 9.774, 31.698, 53.190]},
  {minor: "Arial", face: "LiberationSans", widths: [11.988, 11.988, 34.938, 61.020]},
  {minor: "Times New Roman", face: "LiberationSerif", widths: [12.996, 11.988, 32.976, 52.938]},
  {minor: "Times New Roman", direct: "Calibri", face: "Carlito-Regular", widths: [10.404, 9.774, 31.698, 53.190]},
  {minor: "Calibri", direct: "+mn-lt", face: "Carlito-Regular", widths: [10.404, 9.774, 31.698, 53.190]},
  {minor: "", face: "Helvetica", widths: [11.988, 11.988, 34.938, 61.020]}
];
for (const route of ["command", "file"] as const) for (const control of controls) {
  it(`resolves chart ${control.direct ?? "default"} with minor ${control.minor} (${route})`, async () => {
    const entries = readZipArchiveEntries(original);
    for (const path of ["ppt/charts/chart1.xml", "ppt/theme/theme1.xml"]) {
      function write(node: XmlElement, parent?: string): string {
        if (path.includes("charts/") && node.localName === "latin")
          return control.direct ? `<a:latin typeface="${escapeXlsx(control.direct)}"/>` : "";
        const attributes = node.attributes.map(a => ` ${a.name}="${escapeXlsx(parent === "minorFont" && node.localName === "latin" && a.localName === "typeface" ? control.minor : a.value)}"`).join("");
        return `<${node.name}${attributes}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName)).join("")}</${node.name}>`;
      }
      entries.set(path, new TextEncoder().encode(write(parseXml(new TextDecoder().decode(entries.get(path))))));
    }
    const input = createStoredZipArchive(Object.fromEntries(entries)), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/chart.pptx", input);
      let stderr = "";
      const args = ["--headless", "--convert-to", "pdf", "/chart.pptx"];
      const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
          ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0, stderr);
      const display = PdfDocument.load(await readFuseFile(fs, "/chart.pdf")).getPage(0).evaluateDisplayList();
      const glyphs = display.glyphs, text = glyphs.map(g => g.unicode).join("");
      for (const label of ["A", "B", "First", "Second", "0", "5", "10", "15", "20"])
        assert.ok(text.includes(label), text);
      assert.ok(glyphs.every(g => g.fontName?.split("+").at(-1) === control.face), glyphs.map(g => g.fontName).join(","));
      assert.ok(glyphs.every(g => Math.abs(g.fontSize - 18) < 0.001));
      for (const [i, label] of ["A", "B", "First", "Second"].entries()) {
        const start = text.indexOf(label), word = glyphs.slice(start, start + label.length);
        const width = word.reduce((sum, glyph) => sum + glyph.advanceWidth, 0);
        assert.ok(Math.abs(width - control.widths[i]!) < 0.1, `${label}: ${width}`);
      }
      const bars = display.paths.filter(p => p.fillColor && p.fillColor.b !== p.fillColor.r)
        .flatMap(p => p.segments.filter(s => s.kind === "rect" && s.width !== s.height));
      assert.equal(bars.length, 4);
      assert.ok(bars.every(bar => bar.kind === "rect"));
      const heights = bars.map(bar => bar.height), unit = heights[2]!;
      assert.deepEqual(heights.map(height => Math.round(height / unit)), [2, 4, 1, 3]);
      assert.deepEqual(await readFuseFile(fs, "/chart.pptx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.pdf", "chart.pptx"]);
    } finally { await fs.destroy(); }
  });
}
