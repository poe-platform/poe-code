import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, type PdfEvaluatedPath } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (body: string, styles = "") => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1800" w:right="1800" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
});

function bounds(path: PdfEvaluatedPath) {
  const points = path.segments.flatMap(segment => segment.kind === "rect" ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]]
    : segment.kind === "move" || segment.kind === "line" ? [[segment.x, segment.y]] : []);
  return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
}

for (const mode of ["command", "file", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    const output = (mode === "command" || mode === "file") ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    assert.deepEqual((mode === "command" || mode === "file") ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  }

  // Separately qualified against @matbee/libreoffice-converter 2.7.2 WASM:
  // explicit yellow highlight wins; highlight=none leaves the shading visible.
  for (const context of ["body", "table"])
  for (const kind of ["clear", "solid"]) for (const highlight of ["yellow", "none"])
    it(`preserves ${kind} shading with highlight=${highlight} in ${context} (${mode})`, async () => {
      const paragraph = `<w:p>${run("HH HH", `<w:highlight w:val="${highlight}"/><w:shd w:val="${kind}" w:fill="FFFF00" w:color="0000FF"/>`)}</w:p>`;
      const result = await convert(document(context === "table" ? `<w:tbl><w:tblGrid><w:gridCol w:w="7200"/></w:tblGrid><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph));
      assert.equal(result.exitCode, 0, result.stderr);
      const paths = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().paths.filter(p => p.fillColor);
      assert.ok(paths.length > 0);
      for (const path of paths) assert.deepEqual(path.fillColor, kind === "solid" && highlight === "none" ? {r: 0, g: 0, b: 1} : {r: 1, g: 1, b: 0});
    });

  for (const context of ["body", "table"])
  for (const small of [false, true])
  it(`paints ${small ? "small" : "regular"} run shading in ${context} (${mode})`, async t => {
    const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>';
    const regular = font + '<w:sz w:val="24"/>';
    const target = font + `<w:sz w:val="${small ? 24 : 48}"/><w:color w:val="CC0000"/>`;
    const body = (paint: string) => {
      const paragraph = `<w:p>${run("Before ", regular)}${run("HH HH", target + paint)}${run(" After", regular)}</w:p>`;
      return (context === "table" ? `<w:tbl><w:tblGrid><w:gridCol w:w="7200"/></w:tblGrid><w:tr><w:tc>${paragraph}</w:tc></w:tr><w:tr><w:tc><w:p>${run("Next row", regular)}</w:p></w:tc></w:tr></w:tbl>` : paragraph) + `<w:p>${run("Second body paragraph.", regular)}</w:p>`;
    };
    const control = await convert(document(body("")));
    for (const kind of ["clear", "solid"])
    for (const variant of ["direct", "small", "inherited", "reset"].filter(variant => (variant === "small") === small))
      await t.test(`paints ${kind} run shading ${variant} in ${context} (${mode})`, async () => {
        const shading = `<w:shd w:val="${kind}" w:fill="FFFF00" w:color="0000FF"/>`;
        const properties = variant === "inherited" || variant === "reset"
          ? '<w:rStyle w:val="Shade"/>' + (variant === "reset" ? '<w:shd w:val="nil"/>' : "") : shading;
        const styles = `<w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${shading}</w:rPr></w:style><w:style w:type="character" w:styleId="Shade"><w:name w:val="Shade"/><w:basedOn w:val="Base"/></w:style>`;
        const result = await convert(document(body(properties), styles));
        assert.equal(result.exitCode, 0, result.stderr);
        const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
        assert.equal(control.exitCode, 0, control.stderr);
        const plain = PdfDocument.load(control.output).getPage(0).evaluateDisplayList().glyphs;
        assert.equal(page.glyphs.length, plain.length);
        page.glyphs.forEach((glyph, i) => {
          const expected = plain[i]!;
          assert.deepEqual([glyph.unicode, glyph.color, glyph.fontName, glyph.fontSize], [expected.unicode, expected.color, expected.fontName, expected.fontSize]);
          [...glyph.matrix, glyph.advanceWidth].forEach((value, j) => assert.ok(Math.abs(value - [...expected.matrix, expected.advanceWidth][j]!) < 1e-9, "unchanged glyph layout"));
        });
        const paths = page.paths.filter(path => path.fillColor);
        if (variant === "reset") { assert.equal(paths.length, 0); return; }
        assert.ok(paths.length > 0, "run shading is painted");
        const color = kind === "clear" ? {r: 1, g: 1, b: 0} : {r: 0, g: 0, b: 1};
        for (const path of paths) assert.deepEqual(path.fillColor, color);
        const rects = paths.map(bounds);
        const actual = [Math.min(...rects.map(r => r[0]!)), 792 - Math.max(...rects.map(r => r[3]!)), Math.max(...rects.map(r => r[2]!)), 792 - Math.min(...rects.map(r => r[1]!))];
        // Recorded LibreOffice WASM 24.8.8 bounds from the eight paired controls.
        const expected = variant === "small" ? [128.7, 72, 166.65, 85.75] : [128.7, 72, 204.65, 99.55];
        if (context === "body") actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]!) < 0.06, `${actual} != ${expected}`));
        else {
          const width = actual[2]! - actual[0]!, height = actual[3]! - actual[1]!;
          assert.ok(Math.abs(width - (variant === "small" ? 37.95 : 75.95)) < 0.06, `background width ${width}`);
          assert.ok(Math.abs(height - (variant === "small" ? 13.75 : 27.55)) < 0.06, `background height ${height}`);
        }
        const covered = page.glyphs.filter(g => rects.some(r => g.matrix[4] + g.advanceWidth / 2 > r[0]! && g.matrix[4] + g.advanceWidth / 2 < r[2]! && g.baselineY > r[1]! && g.baselineY < r[3]!));
        assert.equal(covered.map(g => g.unicode).join(""), "HH HH", "includes spaces and excludes neighbors");
      });
  });
}

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves shaded source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("Target", '<w:shd w:val="solid" w:color="000000"/>')}</w:p>`), previous = encode("existing output");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel shaded PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
