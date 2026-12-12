import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(body: string | Uint8Array) {
  const input = typeof body !== "string" ? body : createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Strong" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-size="14pt" fo:color="#ff0000"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

const deleted = (text: string) => `<text:tracked-changes><text:changed-region text:id="deleted"><text:deletion><text:p>${text}</text:p></text:deletion></text:changed-region></text:tracked-changes>`;

function checkStrike(display: Awaited<ReturnType<typeof convert>>, first: number, last: number) {
  const lines = display.paths.flatMap(path => {
    assert.equal(path.segments.length, 2);
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    if (start.x === end.x) return [];
    assert.equal(start.y, end.y);
    assert.ok(path.strokeColor);
    return [{x: start.x, end: end.x, y: start.y}];
  });
  for (const [i, glyph] of display.glyphs.entries()) {
    const center = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strikes = lines.filter(line => center > line.x && center < line.end && line.y > glyph.baselineY && line.y < glyph.baselineY + glyph.fontSize / 2);
    assert.equal(strikes.length, i >= first && i < last ? 1 : 0, `strike coverage at glyph ${i}: ${glyph.unicode}`);
  }
}

it("strikes only the anchored deletion in the supplied ODT", async () => {
  const display = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-review-deletion.odt", import.meta.url))));
  const text = display.glyphs.map(g => g.unicode).join("");
  assert.ok(text.startsWith("Before DELETED MARKERafter."), text);
  const first = text.indexOf("DELETED MARKER");
  checkStrike(display, first, first + "DELETED MARKER".length);
});

it("strikes wrapped deletion spans while preserving plain surrounding text and layout", async () => {
  const words = "deleted words ".repeat(20).trim();
  const span = `<text:span text:style-name="Strong">${words}</text:span>`;
  const actual = await convert(`${deleted(span)}<text:p>Before <text:change text:change-id="deleted"/> after.</text:p>`);
  const plain = await convert(`<text:p>Before ${span} after.</text:p>`);
  assert.equal(actual.glyphs.length, plain.glyphs.length);
  for (const [i, glyph] of actual.glyphs.entries()) {
    const control = plain.glyphs[i]!;
    assert.equal(glyph.unicode, control.unicode);
    assert.equal(glyph.fontSize, control.fontSize);
    assert.equal(glyph.fontName, control.fontName);
    assert.ok(Math.abs(glyph.matrix[4] - control.matrix[4]) < 0.01);
    assert.ok(Math.abs(glyph.baselineY - control.baselineY) < 0.01);
  }
  assert.deepEqual(plain.paths, []);
  const text = actual.glyphs.map(g => g.unicode).join("");
  const first = text.indexOf("deleted"), last = text.indexOf(" after.");
  assert.ok(new Set(actual.glyphs.slice(first, last).map(g => g.baselineY)).size > 1, "deletion wraps across lines");
  checkStrike(actual, first, last);
});

it("does not strike plain text or render an unanchored deletion", async () => {
  const actual = await convert(`${deleted("hidden")}<text:p>Plain control</text:p>`);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Plain control");
  assert.deepEqual(actual.paths, []);
});

it("strikes an unstyled deletion without leaking into the following text", async () => {
  const actual = await convert(`${deleted("X")}<text:p>A<text:change text:change-id="deleted"/>B</text:p>`);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "AXB");
  checkStrike(actual, 1, 2);
});
