import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const run = (text: string, family: string, kern: number | undefined, kind = "", properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="24"/>${kern === undefined ? "" : `<w:kern w:val="${kern}"/>`}${kind === "underline" ? '<w:u w:val="single"/>' : kind ? `<w:${kind}/>` : ""}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
async function convert(body: string, route: string) {
  const encode = (text: string) => new TextEncoder().encode(text);
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/document.xml": encode(`<w:document ${namespace}><w:body><w:p>${body}</w:p><w:sectPr><w:pgMar w:left="1440"/></w:sectPr></w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered ? ["input.docx"] : ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM device spans at 12pt.
// Columns are 6, 26, 30 and 48 repetitions. Long controls distinguish rounding
// the cumulative layout from rounding each glyph or rounding straight to 0.1pt.
const reference = [
  ["Arial", [[48, 208.1, 240.1, 384.1], [16, 69.3, 79.9, 127.9], [40, 173.5, 200.2, 320.3]], 3.1, [3.5, 2.2], [0.6, 0.4], 1.3],
  ["Times New Roman", [[52, 225.3, 259.9, 415.9], [20, 86.6, 100, 160], [36, 156, 180, 288]], 3.1, [3.5, 2.2], [0.7, 0.4], 1.4],
  ["Courier New", [[43.2, 187.2, 216, 345.6], [43.2, 187.2, 216, 345.6], [43.2, 187.2, 216, 345.6]], 2.8, [3.3, 1.8], [0.8, 0.5], 1.9]
] as const;

for (const route of ["command", "sync"]) for (const [family, widths, single, double, thickness, underline] of reference)
for (const [letterIndex, letter] of ["A", "i", "n"].entries()) for (const [countIndex, count] of [6, 26, 30, 48].entries())
it(`rounds the cumulative ${family} ${count}${letter} decoration width (${route})`, async () => {
  const text = letter.repeat(count), plain = await convert(run(text, family, 0), route);
  assert.equal(plain.paths.length, 0);
  for (const kind of count === 6 ? ["underline", "strike", "dstrike"] : ["strike"]) {
    const actual = await convert(run(text, family, 0, kind), route);
    assert.deepEqual(actual.glyphs, plain.glyphs, "decoration measurement preserves every glyph record");
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), text);
    assert.equal(actual.paths.length, kind === "dstrike" ? 2 : 1);
    for (const [line, path] of actual.paths.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const expected = widths[letterIndex]![countIndex]!;
      assert.ok(Math.abs(end.x - start.x - expected) < 1e-6, `${kind} width ${end.x - start.x}, expected ${expected}`);
      assert.equal(start.x, actual.glyphs[0]!.matrix[4]);
      assert.equal(start.y, end.y);
      const offset = kind === "underline" ? -underline : kind === "strike" ? single : double[line]!;
      assert.ok(Math.abs(start.y - actual.glyphs[0]!.baselineY - offset) < 1e-6);
      assert.equal(path.strokeWidth, thickness[kind === "dstrike" ? 1 : 0]);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
  }
});

for (const route of ["async", "file"]) it(`rounds cumulative decoration widths through ${route}`, async () => {
  for (const kind of ["underline", "strike", "dstrike"]) {
    const actual = await convert(run("iiiiii", "Arial", 0, kind), route);
    assert.equal(actual.paths.length, kind === "dstrike" ? 2 : 1);
    for (const path of actual.paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - start.x - 16) < 1e-6);
    }
  }
});
