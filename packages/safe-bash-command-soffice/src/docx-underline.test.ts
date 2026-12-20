import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
// Explicit Arial defaults and heading size select the Liberation Sans metrics used below.
const document = (body: string) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
  "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style></w:styles>')
});
const routes = ["command", "sync"] as const;
async function convert(input: Uint8Array, route: typeof routes[number] | "file" | "async") {
  const original = input.slice(), previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
  const fs = createMemoryFuseFileSystem();
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  const output = route === "command" || route === "file" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
  assert.deepEqual(files.get("/doc.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
  if (result.exitCode) assert.deepEqual(output, previous);
  return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
}

function paintedUnderlines(pdf: PdfDocument, expected: (text: string) => number, bounds?: readonly (readonly [number, number])[]) {
  let boundIndex = 0;
  // Embedded Liberation Sans uses integer thousandths for these glyph advances.
  // Use the horizontal advance: some interpreters include text rise in advanceWidth.
  // These 11pt automatic scripts lay out at 127 twips, then paint at 6.4pt.
  const advance = (glyph: {unicode: string; fontSize: number}) => glyph.fontSize === 6.4
    ? (glyph.unicode === " " ? 569 : glyph.unicode === "Z" ? 1251 : 1366) * 6.35 / 2048
    : (glyph.unicode === " " ? 277 : glyph.unicode === "Z" ? 610 : 666) * glyph.fontSize / 1000;
  for (let page = 0; page < pdf.pageCount; page++) {
    const {glyphs, paths} = pdf.getPage(page).evaluateDisplayList();
    const lines = paths.map(path => {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.ok(path.strokeColor);
      return {left: start.x, right: end.x, y: start.y, width: path.strokeWidth, originOffset: glyphs.some(glyph => Math.abs(glyph.matrix[4] - start.x) < 0.001) ? 0 : 0.1};
    });
    for (const glyph of glyphs) {
      const middle = glyph.matrix[4] + (expected(glyph.unicode) ? advance(glyph) : glyph.advanceWidth) / 2;
      const covered = lines.filter(line => line.y < glyph.baselineY && line.y > glyph.baselineY - glyph.fontSize * 0.25 && line.left < middle && line.right > middle);
      assert.equal(covered.length, expected(glyph.unicode), `underline at ${glyph.unicode} (${middle}, ${glyph.baselineY})`);
      covered.sort((a, b) => b.y - a.y);
      for (const [index, line] of covered.entries()) {
        // Liberation Sans device-rounded geometry: single center/width and double centers/width.
        const metrics = new Map([[11, [1.2, 0.6, 0.8, 2.1, 0.4]], [18, [2, 1, 1.4, 3.2, 0.6]],
          [20, [2.2, 1.1, 1.5, 3.6, 0.7]], [6.4, [0.8, 0.4, 0.5, 1.4, 0.2]]]).get(glyph.fontSize)!;
        const width = covered.length === 1 ? metrics[1]! : metrics[4]!;
        const offset = covered.length === 1 ? metrics[0]! : metrics[2 + index]!;
        assert.ok(Math.abs(line.width - width) < 0.001);
        assert.ok(Math.abs(line.y - (glyph.baselineY - offset)) < 0.001);
      }
    }
    // Common and isolated underlines keep their span; uniform layouts use
    // the integer PDF-device span. A translated path can represent either.
    for (const line of lines) {
      if (bounds) {
        const [left, right] = bounds[boundIndex++]!;
        assert.ok(Math.abs(line.left - left) < 0.001, `underline starts at ${line.left}, expected ${left}`);
        assert.ok(Math.abs(line.right - right) < 0.001, `underline ends at ${line.right}, expected ${right}`);
        continue;
      }
      const row = glyphs.filter(g => line.y < g.baselineY && line.y > g.baselineY - g.fontSize * 0.25);
      const last = row.at(-1)!;
      const right = last.matrix[4] - line.originOffset + advance(last);
      if (expected(" ") && line.right > right + 0.001) {
        assert.ok(Math.abs(line.right - right - advance({unicode: " ", fontSize: last.fontSize})) < 0.001, "soft-wrap decoration retains exactly one selected space");
        assert.ok(line.left < right || lines.some(other => other.y === line.y && Math.abs(other.right - line.left) < 0.001), "space continues the selected word's underline");
        continue;
      }
      assert.ok(row.some(g => Math.abs(g.matrix[4] - line.originOffset - line.left) < 0.001));
      assert.ok(row.some(g => {
        const span = g.matrix[4] - line.originOffset + advance(g) - line.left;
        return [span, Math.trunc(span * 10 + 1e-9) / 10].some(width => Math.abs(line.left + width - line.right) < 0.001);
      }), JSON.stringify({line, row: row.map(g => ({text: g.unicode, x: g.matrix[4], width: g.advanceWidth, baseline: g.baselineY, size: g.fontSize}))}));
    }
  }
  if (bounds) assert.equal(boundIndex, bounds.length, "one underline per selected line");
}

for (const route of ["file", "async"] as const) {
  it(`preserves DOCX underlines through the ${route} wrapper`, async () => {
    const input = document(`<w:p>${run("Single", '<w:u w:val="single"/>')}${run("Double", '<w:u w:val="double"/>')}${run("Plain")}</w:p>` +
      '<w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>Before</w:t><w:br w:type="page"/><w:t>After</w:t></w:r>' + run("Reset") + '</w:p>');
    const actual = await convert(input, route), expected = await convert(input, "command");
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const pdf = PdfDocument.load(actual.output), reference = PdfDocument.load(expected.output);
    assert.equal(pdf.pageCount, 2);
    assert.equal(reference.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), reference.getPage(page).evaluateDisplayList());
    }
  });
  it(`rejects unsupported DOCX underlines atomically through the ${route} wrapper`, async () => {
    const result = await convert(document(`<w:p>${run("Target", '<w:u w:val="longDash"/>')}</w:p>`), route);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("DOCX run underline"), result.stderr);
  });
}

for (const route of routes) {
  it(`underlines only the selected DOCX run using font metrics (${route})`, async () => {
    const result = await convert(document(`<w:p>${run("Before ")}${run("XYZ", '<w:u w:val="single"/>')}${run(" After")}</w:p>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 1);
    paintedUnderlines(pdf, char => Number("XYZ".includes(char)));
  });

  it(`draws two distinct strokes only beneath double-underlined runs (${route})`, async () => {
    const result = await convert(document(`<w:p>${run("plain")}${run("XYZ", '<w:u w:val="double"/>')}${run("none", '<w:u w:val="none"/>')}${run("A", '<w:u w:val="single"/>')}${run("B", '<w:u w:val="single"/>')}${run("after")}</w:p>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "plainXYZnoneABafter");
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.strokeWidth === 0.6).length, 1, "adjacent single-underlined runs share one stroke");
    paintedUnderlines(pdf, char => Number("XYZ".includes(char)) ? 2 : Number("AB".includes(char)));
  });

  it(`keeps double underlines at run width across wrapped lines and a page break (${route})`, async () => {
    const body = `<w:p>${run("before")}${run("XY ".repeat(60) + "Z", '<w:b/><w:i/><w:u w:val="double"/>')}${run("after")}</w:p>` +
      '<w:p><w:r><w:rPr><w:u w:val="double"/></w:rPr><w:t>X</w:t><w:br w:type="page"/><w:t>Y</w:t></w:r>' + run("reset") + '</w:p>';
    const result = await convert(document(body), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    assert.ok(new Set(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY)).size > 2);
    const single = await convert(document(body.split('w:val="double"').join('w:val="single"')), route);
    assert.equal(single.exitCode, 0, single.stderr);
    const control = PdfDocument.load(single.output);
    const bounds: [number, number][] = [];
    for (let page = 0; page < control.pageCount; page++) {
      for (const path of control.getPage(page).evaluateDisplayList().paths) {
        const [start, end] = path.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        bounds.push([start.x, end.x], [start.x, end.x]);
      }
    }
    paintedUnderlines(pdf, char => Number("XYZ ".includes(char)) ? 2 : 0, bounds);
  });

  it(`keeps underlines across wrapping, mixed styles, and internal spaces (${route})`, async () => {
    const body = `<w:p>${run("before")}${run("XY ".repeat(60) + "Z", '<w:b/><w:i/><w:u w:val="single"/>')}${run("after")}</w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("XYZ", '<w:u w:val="single"/>')}</w:p>`;
    const result = await convert(document(body), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    const {glyphs} = pdf.getPage(0).evaluateDisplayList();
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
    assert.deepEqual(baselines.map(baseline => glyphs.filter(glyph => glyph.baselineY === baseline).map(glyph => glyph.unicode).join("")), [
      "before" + "XY ".repeat(24), "XY ".repeat(26), "XY ".repeat(10) + "Zafter", "XYZ"
    ]);
    // Body bounds recorded from @matbee/libreoffice-converter 2.7.2 WASM:
    // layout advances differ from rounded PDF glyph advances, including at
    // selected wrap spaces. Only the body spans are reference-equivalent;
    // the heading retains its existing isolated 35pt span and baseline checks.
    paintedUnderlines(pdf, char => Number("XYZ ".includes(char)), [
      [103.3, 528.8], [72.1, 533], [72.1, 256.1], [72.1, 107.1]
    ]);
  });

  it(`uses the declared heading font size for underlines (${route})`, async () => {
    const result = await convert(document(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("XYZ", '<w:u w:val="single"/>')}</w:p>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.fontSize), [18, 18, 18]);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths[0]!.strokeWidth, 1);
  });

  // Common single scripts are covered by the recorded full-size selection
  // geometry in docx-subscript-underline-boundary.test.ts.
  it(`uses the actual size and baseline for double-underlined scripts (${route})`, async () => {
    const underline = "double";
    const body = `<w:p>${run("before")}${run("X", `<w:sz w:val="40"/><w:u w:val="${underline}"/>`)}${run("Y", `<w:vertAlign w:val="superscript"/><w:u w:val="${underline}"/>`)}${run("Z", `<w:vertAlign w:val="subscript"/><w:u w:val="${underline}"/>`)}${run("after")}</w:p>`;
    const result = await convert(document(body), route);
    assert.equal(result.exitCode, 0, result.stderr);
    paintedUnderlines(PdfDocument.load(result.output), char => "XYZ".includes(char) ? 2 : 0);
  });

  for (const value of ["none", "off", "false", "0"]) it(`disables explicit DOCX underline ${value} (${route})`, async () => {
    const result = await convert(document(`<w:p>${run("X", '<w:u w:val="single"/>')}${run("off", `<w:b/><w:u w:val="${value}"/>`)}${run("Y", '<w:u w:val="single"/>')}${run("reset")}</w:p>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    paintedUnderlines(PdfDocument.load(result.output), char => Number("XY".includes(char)));
  });

  it(`keeps run underlining across an explicit page break (${route})`, async () => {
    const result = await convert(document('<w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>X</w:t><w:br w:type="page"/><w:t>Y</w:t></w:r>' + run("reset") + '</w:p>'), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    paintedUnderlines(pdf, char => Number("XY".includes(char)));
  });

  for (const attributes of ['w:val="longDash"', 'w:val="single" w:themeColor="accent1"'])
    it(`rejects unsupported underline ${attributes} atomically (${route})`, async () => {
      const result = await convert(document(`<w:p>${run("Target", `<w:u ${attributes}/>` )}</w:p>`), route);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("DOCX run underline"), result.stderr);
    });
}

it("keeps double underline strokes on shaped glyph advances", async () => {
  const result = await convert(document(`<w:p><w:pPr><w:bidi/></w:pPr>${run("plain")}${run("XYZ", '<w:u w:val="double"/>')}${run("none", '<w:u w:val="none"/>')}${run("A", '<w:u w:val="single"/>')}</w:p>`), "command");
  assert.equal(result.exitCode, 0, result.stderr);
  const {glyphs, paths} = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(g => g.unicode).join(""), "plainXYZnoneA");
  assert.equal(paths.length, 7);
  for (const glyph of glyphs) {
    // RTL glyph paint sits 0.1pt left of the decoration layout. Embedded PDF
    // widths round to thousandths of an em; shaping uses font units.
    const lines = paths.filter(path => {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      return Math.abs(start.x - 0.1 - glyph.matrix[4]) < 0.001 && Math.abs(end.x - 0.1 - glyph.matrix[4] - glyph.advanceWidth) < glyph.fontSize / 1000;
    });
    assert.equal(lines.length, "XYZ".includes(glyph.unicode) ? 2 : Number(glyph.unicode === "A"), glyph.unicode);
    if (lines.length === 2) {
      const top = lines[0]!.segments[0]!, bottom = lines[1]!.segments[0]!;
      assert.ok(top.kind === "move" && bottom.kind === "move");
      assert.ok(glyph.baselineY > top.y && top.y - bottom.y > lines[0]!.strokeWidth);
    }
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves underlined DOCX and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("Target", '<w:u w:val="double"/>')}</w:p>`), previous = encode("existing output");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel underlined PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
