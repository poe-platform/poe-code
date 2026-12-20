import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const ranges = {
  uniform: [["iiii nnnnn mmmmmmm", true, "000000"]],
  colors: [["iiii ", true, "000000"], ["nnnnn ", true, "CC0000"], ["mmmmmmm", true, "0000CC"]],
  prefix: [["plain ", false, "000000"], ["iiii ", true, "000000"], ["nnnnn", true, "CC0000"]],
  suffix: [["iiii ", true, "000000"], ["nnnnn", true, "CC0000"], [" plain", false, "000000"]],
  isolated: [["iiii", true, "000000"], [" plain ", false, "000000"], ["nnnnn", true, "CC0000"]],
  separated: [["iiii ", true, "000000"], ["nnnnn", true, "CC0000"], [" plain ", false, "000000"], ["iiii ", true, "000000"], ["nnnnn", true, "CC0000"]]
} as const;
type Route = "command" | "file" | "async" | "sync";

async function convert(family: string, size: number, mode: keyof typeof ranges, route: Route) {
  const body = ranges[mode].map(([text, underline, color]) => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/><w:u w:val="${underline ? "single" : "none"}"/><w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  const input = createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const output = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...output}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...output});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const document = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(document.pageCount, 1);
    return document.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Compact device spans recorded from Matbee LibreOffice WASM 2.7.2:
// uniform; common black/red; three-color red/blue; isolated black.
const references = [
  ["Arial", 8, 80.4, 9.3, 22.2, 24.4, 46.6, 7.1],
  ["Arial", 12, 120.6, 14, 33.3, 36.7, 69.9, 10.6],
  ["Arial", 18, 181, 21, 50, 55, 104.9, 16],
  ["Times New Roman", 8, 76.4, 10.9, 20, 22, 43.5, 8.8],
  ["Times New Roman", 12, 114.6, 16.3, 30, 33, 65.3, 13.3],
  ["Times New Roman", 18, 172, 24.5, 45, 49.5, 98, 20]
] as const;

for (const route of ["command", "sync"] as const)
for (const [family, size, uniform, black, red, middle, blue, isolated] of references)
for (const mode of Object.keys(ranges) as (keyof typeof ranges)[])
it(`preserves ${family} ${size}pt ${mode} underline range widths (${route})`, async () => {
  const actual = await convert(family, size, mode, route);
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), ranges[mode].map(([text]) => text).join(""), "text occurs exactly once");
  const widths = mode === "uniform" ? [uniform] : mode === "colors" ? [black, middle, blue]
    : mode === "isolated" ? [isolated, red] : mode === "separated" ? [black, red, black, red] : [black, red];
  assert.equal(actual.paths.length, widths.length);
  let glyphIndex = 0, pathIndex = 0;
  for (const [text, underline, color] of ranges[mode]) {
    const glyph = actual.glyphs[glyphIndex]!;
    if (underline) {
      const path = actual.paths[pathIndex]!, [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - start.x - widths[pathIndex]!) < 1e-6, `span ${end.x - start.x}, expected ${widths[pathIndex]}`);
      const local = mode === "uniform" || mode === "isolated";
      assert.ok(Math.abs(start.x - glyph.matrix[4] + (local ? 0 : 0.1)) < 1e-6, "preserve the selection's existing paint origin");
      assert.equal(start.y, end.y);
      assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, glyph.baselineY]);
      assert.deepEqual(path.strokeColor, {r: color === "CC0000" ? 0.8 : 0, g: 0, b: color === "0000CC" ? 0.8 : 0});
      pathIndex++;
    }
    glyphIndex += text.length;
  }
});

for (const route of ["file", "async"] as const)
it(`preserves separated common underline ranges through ${route}`, async () => {
  const actual = await convert("Arial", 12, "separated", route);
  const retained = await convert("Arial", 12, "separated", "command");
  assert.deepEqual(actual.paths, retained.paths);
  assert.deepEqual(actual.glyphs, retained.glyphs);
});
