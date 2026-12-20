import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-underline-portions.json" with {type: "json"};

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.3"';
function fixture(reverse: boolean, mode: string, properties = 'fo:font-weight="normal" style:letter-kerning="false"', split = false,
  reset = 'style:text-underline-style="none" style:text-underline-type="single"') {
  const span = (value: string, style: string) => (split ? [...value] : [value]).map(part => `<text:span text:style-name="${style}">${part}</text:span>`).join("");
  const content = mode === "whole" ? span("BeforeInnerAfter", "T1") : mode === "nested-toggle"
    ? span(`Before${span("Inner", "T2")}After`, "T1")
    : span("Before", "T1") + span("Inner", mode === "same-split" ? "T1" : "T2") + span("After", "T1");
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:text-align="left"/></style:style>${[reverse ? 'style:text-underline-style="solid" style:text-underline-type="single"' : "", reverse ? reset : 'style:text-underline-style="solid" style:text-underline-type="single"'].map((underline, index) => `<style:style style:name="T${index + 1}" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" ${properties} fo:color="#0000ff" ${underline}/></style:style>`).join("")}</office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${content}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles/><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-top="72pt" fo:margin-bottom="72pt" fo:margin-left="72pt" fo:margin-right="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`),
    "META-INF/manifest.xml": encode('<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>')
  });
}

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten: forward toggles complete portions. The original reverse controls
// keep type=single alongside style=none, so their effective underline stays on.
// Recorded style-only off declarations complete both portions too. Complete
// off is an equivalent effective state; none+single remains a continuous control.
// Glyph traces and single-line endpoints use the same recorded WASM controls.
for (const sample of reference) it(`completes ODT single-underline portions: ${sample.reverse ? sample.reset ?? "false-off" : "forward"} ${sample.mode}`, async () => {
  const input = fixture(sample.reverse, sample.mode, undefined, false, sample.reset), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.images.length, 0);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "BeforeInnerAfter");
    for (const [index, glyph] of display.glyphs.entries()) {
      assert.equal(glyph.fontName, sample.font);
      assert.equal(glyph.fontSize, sample.size);
      assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index} x: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0001);
      const [r, g, b] = sample.color;
      assert.deepEqual(glyph.color, {r, g, b});
    }
    const outlines = display.glyphs.map(g => g.outline?.segments.map(s => Object.fromEntries(Object.entries(s).map(([key, value]) =>
      [key, typeof value === "number" ? Number(((value - (key.startsWith("x") ? g.matrix[4] : g.baselineY)) / g.fontSize).toFixed(6)) : value]))));
    assert.equal(createHash("sha256").update(JSON.stringify(outlines)).digest("hex"), sample.outlineSha256);
    assert.equal(display.paths.length, sample.lines.length);
    display.paths.forEach((path, index) => {
      const expected = sample.lines[index]!, [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      [start.x, page.height - start.y, end.x, page.height - end.y].forEach((value, axis) =>
        assert.ok(Math.abs(value - expected.rect[axis]!) < 0.0001, `recorded stroke endpoint: ${value}, expected ${expected.rect[axis]}`));
      assert.ok(Math.abs(path.strokeWidth - expected.width) < 0.0001);
      const [r, g, b] = expected.color;
      assert.deepEqual(path.strokeColor, {r, g, b});
    });
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps underline portions atomic on ${failure}`, async () => {
  const input = fixture(true, "nested-toggle", undefined, false, 'style:text-underline-style="none"'), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel underline portions");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "cancellation" ? error => error === reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const reverse of [false, true])
for (const properties of [
  'fo:font-weight="bold"', 'fo:font-style="italic"',
  "",
  'fo:letter-spacing="1.5pt"', 'fo:letter-spacing="-0.75pt"',
  'style:letter-kerning="true"', 'style:text-position="super 58%"',
] as const) it(`joins equivalent single-underline ${reverse ? "off" : "on"} runs with ${properties || "ordinary metrics"}`, async () => {
  const displays = [];
  for (const split of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", fixture(reverse, "sibling-toggle", properties, split, 'style:text-underline-style="none"'));
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      displays.push(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList());
    } finally {await fs.destroy();}
  }
  const [whole, split] = displays;
  if (!properties) {
    assert.equal(split!.paths.length, whole!.paths.length, "equivalent runs join one stroke per selection");
    for (const [index, path] of split!.paths.entries()) {
      const wanted = whole!.paths[index]!;
      assert.equal(path.strokeWidth, wanted.strokeWidth);
      assert.deepEqual(path.strokeColor, wanted.strokeColor);
      assert.equal(path.segments.length, wanted.segments.length);
      for (const [i, segment] of path.segments.entries()) {
        const expected = wanted.segments[i]!;
        assert.ok((segment.kind === "move" || segment.kind === "line") && (expected.kind === "move" || expected.kind === "line"));
        assert.equal(segment.kind, expected.kind);
        assert.ok(Math.abs(segment.x - expected.x) < 1e-9);
        assert.equal(segment.y, expected.y);
      }
    }
  }
  assert.equal(whole!.glyphs.map(g => g.unicode).join(""), "BeforeInnerAfter");
  assert.equal(split!.glyphs.length, whole!.glyphs.length);
  for (const [index, glyph] of split!.glyphs.entries()) {
    const wanted = whole!.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color],
      [wanted.unicode, wanted.fontName, wanted.fontSize, wanted.color]);
    assert.ok(Math.abs(glyph.advanceWidth - wanted.advanceWidth) < 1e-9);
    glyph.matrix.forEach((value, i) => assert.ok(Math.abs(value - wanted.matrix[i]!) < 1e-9));
    assert.equal(glyph.baselineY, wanted.baselineY);
  }
});
