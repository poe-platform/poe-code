import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const run = (text: string, family: string, kern: number | undefined, kind = "", properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="24"/>${kern === undefined ? "" : `<w:kern w:val="${kern}"/>`}${kind ? `<w:${kind}/>` : ""}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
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

// Recorded @matbee/libreoffice-converter 2.7.2 WASM widths at 12pt.
// These words contain no kerning pairs; enabling kerning must retain the device span.
for (const route of ["command", "sync"]) for (const [family, widths, single, double, thickness] of [
  ["Arial", [10.6, 33.3], 3.1, [3.5, 2.2], [0.6, 0.4]],
  ["Times New Roman", [13.3, 30], 3.1, [3.5, 2.2], [0.7, 0.4]],
  ["Courier New", [28.8, 36], 2.8, [3.3, 1.8], [0.8, 0.5]]
] as const) for (const [index, text] of ["iiii", "nnnnn"].entries()) for (const kern of [undefined, 0, 24])
it(`retains ${family} ${text} strike widths with kern=${kern} (${route})`, async () => {
  const plain = await convert(run(text, family, kern), route);
  assert.equal(plain.paths.length, 0);
  for (const kind of ["strike", "dstrike"]) {
    const actual = await convert(run(text, family, kern, kind), route);
    assert.deepEqual(actual.glyphs, plain.glyphs);
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), text);
    assert.equal(actual.paths.length, kind === "strike" ? 1 : 2);
    for (const [line, path] of actual.paths.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - start.x - widths[index]!) < 1e-6, `strike width ${end.x - start.x}, expected ${widths[index]}`);
      assert.equal(start.x, actual.glyphs[0]!.matrix[4]);
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(start.y - actual.glyphs[0]!.baselineY - (kind === "strike" ? single : double[line]!)) < 1e-6);
      assert.equal(path.strokeWidth, thickness[kind === "strike" ? 0 : 1]);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
  }
});

for (const route of ["async", "file"]) it(`retains enabled-kerning strike width through ${route}`, async () => {
  const actual = await convert(run("nnnnn", "Arial", 24, "dstrike"), route);
  assert.equal(actual.paths.length, 2);
  for (const path of actual.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - 33.3) < 1e-6);
  }
});

for (const route of ["command", "sync"]) for (const kind of ["strike", "dstrike"])
it(`keeps real pair adjustments in ${kind} layout width (${route})`, async () => {
  const plain = await convert(run("AVAVAV", "Arial", 24), route);
  const actual = await convert(run("AVAVAV", "Arial", 24, kind), route);
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.equal(actual.paths.length, kind === "strike" ? 1 : 2);
  // Embedded font: 8196 advance units minus 760 pair units, at 12pt / 2048 UPEM.
  // The 43.5703125pt layout span truncates to 43.5pt, not the unkerned 48pt.
  for (const path of actual.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - 43.5) < 1e-6);
  }
});

for (const route of ["command", "sync"]) it(`keeps enabled-kerning strikes separate at gaps and color changes (${route})`, async () => {
  const actual = await convert(run("iiii", "Arial", 24, "strike") + run(" ", "Arial", 0)
    + run("nnnnn", "Arial", 24, "dstrike", '<w:color w:val="CC0000"/>'), route);
  assert.equal(actual.paths.length, 3);
  for (const [i, path] of actual.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - (i ? 33.3 : 10.6)) < 1e-6);
    assert.deepEqual(path.strokeColor, {r: i ? 0.8 : 0, g: 0, b: 0});
  }
  const end = actual.paths[0]!.segments[1]!, start = actual.paths[1]!.segments[0]!;
  assert.ok(end.kind === "line" && start.kind === "move" && end.x < start.x);
});
