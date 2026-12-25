import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-note-position/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1); never run an oracle in tests.
// Command and sync cover both renderers; async retains signed/zero controls for both note kinds.
for (const route of ["command", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" || sample.font === "LiberationSans" && sample.size === 12))
it(`DOCX note position matches recorded ${sample.name} metrics (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-position/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route), text = glyphs.map(g => g.unicode).join("");
  assert.equal(text, `Before ${sample.kind === "footnote" ? "1" : "i"}after.Second body paragraph.${sample.kind === "footnote" ? "1" : "i"}Before X AfterSecond paragraph`);
  const before = glyphs[text.lastIndexOf("Before")]!, script = glyphs[text.indexOf("X")]!, after = glyphs[text.indexOf("A")]!, next = glyphs[text.lastIndexOf("Second")]!;
  close(script.fontSize, sample.size, "painted font size");
  assert.equal(script.fontName.replaceAll("-", ""), sample.font.replaceAll("-", ""));
  close(script.baselineY - before.baselineY, sample.rise, "relative baseline");
  close(792 - before.baselineY, sample.noteY, "note baseline", 0.06);
  close(792 - next.baselineY, sample.nextY, "following note paragraph baseline", 0.06);
  close(after.baselineY, before.baselineY, "following run baseline");
  close(after.matrix[4]! - script.matrix[4]!, sample.advance, "script and space advance", 0.15);
  for (const glyph of glyphs.slice(text.lastIndexOf("Before"))) if (glyph !== script) assert.equal(glyph.fontSize, 12);
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", position?: string) {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const offset = position === undefined ? "" : `<w:position w:val="${position}"/>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run("A")}${run("B", offset)}${run("C", offset + '<w:b/><w:i/><w:color w:val="FF0000"/>')}${run("D", position === undefined ? "" : '<w:vertAlign w:val="superscript"/><w:position w:val="0"/>')}${run("E")}${run("F", '<w:vertAlign w:val="superscript"/>')}${run("G", '<w:vertAlign w:val="subscript"/>')}</w:p><w:p>${run("Next")}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const) {
  for (const position of [-6, 6]) it(`${kind} keeps adjacent formatting, zero resets and automatic scripts (${route}, ${position})`, async () => {
    const all = await convert(note(kind, String(position)), route);
    const start = all.findIndex(g => g.unicode === "A"), glyphs = all.slice(start);
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGNext");
    const baseline = glyphs[0]!.baselineY;
    for (const glyph of glyphs.slice(0, 7)) {
      close(glyph.fontSize, "FG".includes(glyph.unicode) ? 7 : 12, `${glyph.unicode} font size`);
      close(glyph.baselineY - baseline, "BC".includes(glyph.unicode) ? Math.sign(position) * 3.45
        : glyph.unicode === "F" ? 4.75 : glyph.unicode === "G" ? -1 : 0, `${glyph.unicode} baseline`);
    }
    assert.equal(glyphs[2]!.fontName, "LiberationSans-BoldItalic");
    assert.deepEqual(glyphs[2]!.color, {r: 1, g: 0, b: 0});
    assert.ok(glyphs[7]!.baselineY < baseline - 13);
  });
  it(`${kind} explicit zero matches omitted position (${route})`, async () => {
    const omitted = await convert(note(kind), route), zero = await convert(note(kind, "0"), route);
    // Explicit formatting can split a horizontal paint portion on the 720-DPI grid.
    const geometry = (glyphs: typeof zero) => glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix.map((value, coordinate) => coordinate === 4 ? 0 : Number(value.toFixed(9))), Number(g.baselineY.toFixed(9))]);
    assert.deepEqual(geometry(zero), geometry(omitted));
    zero.forEach((glyph, index) => assert.ok(Math.abs(glyph.matrix[4] - omitted[index]!.matrix[4]) <= 0.100001));
  });
}
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["invalid position", "oversized note", "output limit", "cancellation"] as const)
it(`${kind} position preserves source and previous output on ${failure}`, async () => {
  const input = note(kind, failure === "invalid position" ? "1.5" : failure === "oversized note" ? "2147483647" : "-6");
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    let stderr = "";
    const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "output limit" || failure === "cancellation") await assert.rejects(async () => result,
      failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      assert.equal((await result).exitCode, 1);
      assert.ok(stderr.includes(failure === "invalid position" ? "Invalid DOCX run position" : kind === "footnote" ? "does not fit" : "taller than the text column"), stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
