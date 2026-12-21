import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(font: string, size: number, mode: string, position: string, body?: string) {
  const properties = `<style:text-properties style:text-position="${position}"/>`;
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="P" style:family="paragraph" style:parent-style-name="Base">${mode === "paragraph" ? properties : ""}</style:style>
      <style:style style:name="Script" style:family="text"${mode === "inherited" ? ' style:parent-style-name="Parent"' : ""}>${mode === "inherited" ? "" : properties}</style:style>
      <style:style style:name="Normal" style:family="text"><style:text-properties style:text-position="0% 100%"/></style:style>
      <style:style style:name="Strong" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic" fo:color="#123456"/></style:style>
      </office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body ?? (mode === "paragraph" ? "ABC" : mode === "nested" ? '<text:span text:style-name="Script">A<text:span text:style-name="Normal">B</text:span>C</text:span>' : 'A<text:span text:style-name="Script">B</text:span>C')}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
      <style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${font}" fo:font-size="${size}pt"/></style:style>
      <style:style style:name="Parent" style:family="text">${properties}</style:style>
      </office:styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(new TextDecoder().decode(bytes));
  assert.ok(parts.has("[Content_Types].xml"));
  assert.ok(parts.has("_rels/.rels"));
  const runs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
  return runs.flatMap(run => {
    const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
    const value = (name: string, attribute = "val") => properties.find(node => node.localName === name)?.attributes.find(attr => attr.localName === attribute)?.value;
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    return [...text].map(text => ({text, alignment: value("vertAlign") ?? "baseline", position: value("position"), size: Number(value("sz")) / 2, font: value("rFonts", "ascii"), bold: properties.some(node => node.localName === "b"), italic: properties.some(node => node.localName === "i"), color: value("color")}));
  });
}
async function convert(input: Uint8Array, route: "command" | "map" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const files = new Map([["/input.odt", input]]), args = ["--headless", "--convert-to", "docx", "/input.odt"];
    let diagnostic = "";
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const result = route === "map" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(files.get("/input.odt"), input);
    return inspect(route === "map" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  } finally {await fs.destroy();}
}

// Recorded DOCX run/style semantics from @matbee/libreoffice-converter 2.7.2
// (wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0). Resolve rStyle before
// comparing alignment. Reference base-size fallback in inherited/reset contexts
// is outside this positioning check; our runs must retain their source size.
for (const effect of ["super", "sub"] as const) {
  const alignment = `${effect}script`;
  const cases: {font: string; size: number; mode: string; alignments: string[]}[] =
    JSON.parse(await readFile(new URL(`./fixtures/odt-docx-${alignment}.json`, import.meta.url), "utf8"));
  for (const {font, size, mode, alignments} of cases) test(`ODT to DOCX automatic ${alignment}: ${font} ${size}pt ${mode}`, async () => {
    const glyphs = await convert(document(font, size, mode, `${effect} 58%`));
    assert.equal(glyphs.map(g => g.text).join(""), "ABC");
    assert.deepEqual(glyphs.map(g => g.alignment), alignments);
    assert.ok(glyphs.every(g => g.size === size && g.font === font && g.position === undefined));
    const normal = await convert(document(font, size, mode, "0% 100%"));
    assert.ok(normal.every(g => g.alignment === "baseline" && g.size === size && g.font === font));
  });

  test(`ODT DOCX scopes preserve inherited ${alignment}, counted spaces and surrounding font properties`, async () => {
    const glyphs = await convert(document("Arial", 24, "inherited", effect, '<text:span text:style-name="Script">A<text:span text:style-name="Strong">B<text:s text:c="2"/><text:span text:style-name="Normal">C<text:span>D</text:span></text:span>E</text:span>F</text:span>G'));
    assert.equal(glyphs.map(g => g.text).join(""), "AB  CDEFG");
    assert.deepEqual(glyphs.map(g => g.alignment), [alignment, alignment, alignment, alignment, "baseline", "baseline", alignment, alignment, "baseline"]);
    assert.ok(glyphs.every(g => g.size === 24 && g.font === "Arial"));
    assert.ok(glyphs.slice(1, 7).every(g => g.bold && g.italic && g.color === "123456"));
    assert.ok([glyphs[0]!, ...glyphs.slice(7)].every(g => !g.bold && !g.italic && g.color === undefined));
  });
  for (const route of ["map", "file"] as const) test(`ODT DOCX ${alignment} through ${route} API`, async () => {
    const glyphs = await convert(document("Arial", 12, "nested", `${effect} 58%`), route);
    assert.deepEqual(glyphs.map(g => [g.text, g.alignment]), [["A", alignment], ["B", "baseline"], ["C", alignment]]);
  });
  for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`ODT DOCX ${alignment} keeps source and destination on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    try {
      const input = document("Arial", 24, "nested", `${effect} 58%`), previous = encode("previous DOCX"), reason = new Error("cancel DOCX conversion");
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
        stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
      error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    } finally {await fs.destroy();}
  });
}

// Compact numeric run/style outcomes recorded from the same WASM exports above.
// Paragraph exports sometimes fall back to 12pt; preserve our source context.
const numericCases: {font: string; size: number; mode: string; value: string; referenceBaseSize: number; position: string | null; halfPoints: number | null; alignment: string; rise?: number}[] =
  JSON.parse(await readFile(new URL("./fixtures/odt-docx-numeric-position.json", import.meta.url), "utf8"));
for (const reference of numericCases) test(`ODT DOCX numeric ${reference.value}: ${reference.font} ${reference.size}pt ${reference.mode}`, async () => {
  const {font, size, mode, value, alignment} = reference;
  const glyphs = await convert(document(font, size, mode, value));
  assert.equal(glyphs.map(g => g.text).join(""), "ABC");
  const offset = Number(value.split("%")[0]);
  for (const [index, glyph] of glyphs.entries()) {
    const affected = mode === "paragraph" || (mode === "nested" ? index !== 1 : index === 1);
    assert.equal(glyph.font, font);
    assert.equal(glyph.alignment, affected ? alignment : "baseline");
    assert.equal(glyph.position, affected && mode !== "inherited" ? String(Math.sign(offset) * Math.round(size * 2 * Math.abs(offset) / 100)) : undefined);
    assert.equal(glyph.size, affected && mode !== "inherited" ? Math.round(size * 2 * 0.7) / 2 : size);
    if (affected && reference.referenceBaseSize === size && mode !== "inherited") {
      assert.equal(glyph.position, reference.position);
      assert.equal(glyph.size * 2, reference.halfPoints);
    }
  }
});
for (const offset of [10, -10, 50, -50]) test(`ODT DOCX ${offset}% uses the unscaled inherited font size and symmetric rounding`, async () => {
  const glyphs = await convert(document("Arial", 12.5, "span", `${offset}% 70%`, '<text:span text:style-name="Script">A<text:span text:style-name="Strong">B<text:s text:c="2"/><text:span text:style-name="Normal">C<text:span>D</text:span></text:span>E</text:span>F</text:span>G'));
  assert.equal(glyphs.map(g => g.text).join(""), "AB  CDEFG");
  for (const [index, glyph] of glyphs.entries()) {
    const affected = ![4, 5, 8].includes(index);
    assert.equal(glyph.position, affected ? String(Math.sign(offset) * Math.round(25 * Math.abs(offset) / 100)) : undefined);
    assert.equal(glyph.size, affected ? 9 : 12.5);
    assert.equal(glyph.font, "Arial");
  }
  assert.ok(glyphs.slice(1, 7).every(g => g.bold && g.italic && g.color === "123456"));
});
for (const route of ["map", "file"] as const) test(`ODT DOCX numeric positioning through ${route} API`, async () => {
  const glyphs = await convert(document("Arial", 24, "nested", "-25% 70%"), route);
  assert.deepEqual(glyphs.map(g => [g.text, g.position, g.size]), [["A", "-12", 17], ["B", undefined, 24], ["C", "-12", 17]]);
});

for (const route of ["retained", "sync"] as const) for (const reference of numericCases.filter(c => c.mode === "span"))
test(`ODT DOCX numeric ${reference.value} renders in ${route}: ${reference.font} ${reference.size}pt`, async () => {
  const files = new Map([["/input.odt", document(reference.font, reference.size, "span", reference.value)]]);
  assert.equal((await runSofficeCli(["--convert-to", "docx", "/input.odt"], files)).exitCode, 0);
  const args = ["--convert-to", "pdf", "/input.docx"];
  assert.equal((route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files)).exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABC");
  assert.equal(glyphs[1]!.fontSize, reference.halfPoints! / 2);
  assert.ok(Math.abs(glyphs[1]!.baselineY - glyphs[0]!.baselineY - reference.rise!) < 0.01);
  assert.equal(glyphs[0]!.baselineY, glyphs[2]!.baselineY);
});
for (const failure of ["output limit", "cancellation"] as const) test(`ODT DOCX numeric positioning preserves atomic output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    const input = document("Arial", 24, "nested", "-25% 70%"), previous = encode("previous DOCX"), reason = new Error("cancel numeric DOCX");
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const command = createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
