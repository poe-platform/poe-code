import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-story-double-strike/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  let largestRead = 0;
  const filesystem = {...fs,
    async read(...args: Parameters<typeof fs.read>) {largestRead = Math.max(largestRead, args[3]); return fs.read(...args); }
  };
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs: filesystem, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    if (route === "command" || route === "file") {
      assert.ok(largestRead > 0 && largestRead <= 16384, `bounded source reads: ${largestRead}`);
    }
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Supplied inputs omit only the unused stylesWithEffects part.
for (const route of ["command", "async", "sync"] as const) for (const sample of measurements)
it(`retains DOCX story double strike ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-double-strike/${sample.name}.docx`, import.meta.url)));
  const {glyphs, paths} = await convert(input, route);
  const marked = glyphs.filter(g => g.unicode === "H");
  assert.equal(marked.length, 4);
  close(marked[0]!.baselineY, sample.baseline, "story baseline", 0.051);
  assert.equal(glyphs.filter(g => g.baselineY === marked[0]!.baselineY).map(g => g.unicode).join(""), "Before HH HH After");
  for (const [index, glyph] of marked.entries()) {
    assert.equal(glyph.fontSize, sample.size);
    close(glyph.matrix[4]!, sample.glyphX[index]!, "glyph position", 0.15);
  }
  assert.equal(paths.length, sample.strokes.length, "two strokes for double strike, one for single, none for resets");
  for (const [index, path] of paths.entries()) {
    const expected = sample.strokes[index]!;
    const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
    assert.equal(points.length, 2);
    close(points[0]!.y - marked[0]!.baselineY, expected.offset, "stroke center", 0.051);
    close(path.strokeWidth!, expected.width, "stroke thickness", 0.051);
    close(points[0]!.x, expected.left, "stroke start", 0.15);
    close(points[1]!.x, expected.right, "stroke end", 0.15);
    close(points[1]!.y, points[0]!.y, "horizontal stroke");
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    assert.ok(points[0]!.x < marked[1]!.matrix[4] && points[1]!.x > marked[2]!.matrix[4], "strike spans the separating space");
  }
});

for (const route of ["command", "file"] as const) for (const failure of ["output limit", "cancellation", "mid-conversion cancellation"] as const) it(`keeps story double strike conversion atomic on ${failure} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-double-strike/header-direct.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const filesystem = {...fs, async read(...args: Parameters<typeof fs.read>) {
      const bytes = await fs.read(...args);
      if (failure === "mid-conversion cancellation") controller.abort();
      return bytes;
    }};
    const options = failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {};
    const args = ["--convert-to", "pdf", "/doc.docx"], context = {cwd: "/", signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {...context, ...options, filesystem})
      : createSofficeCommand(options).execute({...context, command: "soffice", env: {}, fs: filesystem,
        ...createCommandArguments(args), stdin: toByteSource("")
      }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const) for (const kind of ["header", "footer"] as const) for (const size of [12, 24])
it(`keeps inherited, reset and positioned strikes separate in ${kind} at ${size}pt (${route})`, async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const run = (text: string, properties: string) => `<w:r><w:rPr><w:rFonts w:ascii="Cambria"/><w:sz w:val="${size * 2}"/><w:b/><w:i/><w:color w:val="CC0000"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  // Keep body text plain while document defaults exercise story inheritance.
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${ns}" xmlns:r="${rels}"><w:body><w:p><w:r><w:rPr><w:dstrike w:val="0"/></w:rPr><w:t>Body</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${rels}/${kind}" Target="story.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="${ns}"><w:docDefaults><w:rPrDefault><w:rPr><w:dstrike/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Plain"><w:rPr><w:dstrike w:val="false"/></w:rPr></w:style><w:style w:type="character" w:styleId="Double"><w:name w:val="Double"/><w:rPr><w:dstrike/></w:rPr></w:style><w:style w:type="character" w:styleId="Reset"><w:name w:val="Reset"/><w:basedOn w:val="Double"/><w:rPr><w:dstrike w:val="off"/></w:rPr></w:style></w:styles>`,
    "word/story.xml": `<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${ns}"><w:p>${run("DD DD", "")}</w:p><w:p><w:pPr><w:pStyle w:val="Plain"/></w:pPr>${run("PP", "")}${run("HH HH", '<w:rStyle w:val="Double"/><w:position w:val="6"/>')}${run("RR", '<w:rStyle w:val="Reset"/>')}${run("FF", '<w:rStyle w:val="Double"/><w:dstrike w:val="0"/>')}${run("SS", '<w:strike/><w:dstrike w:val="false"/>')}${run("ZZ", '<w:dstrike/><w:strike w:val="off"/>')}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
  const {glyphs, paths} = await convert(input, route);
  assert.equal(paths.length, 7);
  for (const glyph of glyphs.filter(g => "DHP RFSZ".includes(g.unicode) && g.fontName.includes("Caladea"))) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = paths.filter(path => {
      const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
      return points[0]!.x <= middle && points[1]!.x >= middle && points[0]!.y > glyph.baselineY && points[0]!.y < glyph.baselineY + size / 2;
    });
    assert.equal(strokes.length, "DH Z".includes(glyph.unicode) ? 2 : glyph.unicode === "S" ? 1 : 0, `strike coverage of ${glyph.unicode}`);
    if (strokes.length === 2) for (const [index, path] of strokes.entries()) {
      const point = path.segments[0]!;
      assert.ok("y" in point);
      // Selected Caladea bold/italic face: 290-unit position, 50-unit thickness.
      close(point.y - glyph.baselineY, (size === 24 ? [7.2, 4.8] : [3.6, 2.4])[index]!, "selected face offset");
      close(path.strokeWidth!, size === 24 ? 0.8 : 0.4, "selected face thickness");
      assert.deepEqual(path.strokeColor, {r: 0.8, g: 0, b: 0});
    }
  }
  const raised = glyphs.find(g => g.unicode === "H")!, plain = glyphs.find(g => g.unicode === "P")!;
  assert.ok(raised.baselineY > plain.baselineY + 3, "strike follows the explicitly raised glyph baseline");
});
