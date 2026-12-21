import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const document = (text: string, stops = [4320], properties = "", section = "", leaders: (string | undefined)[] = []) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:tabs>${stops.map((position, index) => `<w:tab w:val="left" w:pos="${position}"${leaders[index] === undefined ? "" : ` w:leader="${leaders[index]}"`}/>`).join("")}</w:tabs>${properties}</w:pPr><w:r><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r></w:p>${section || '<w:sectPr><w:pgMar w:left="1080" w:right="1080" w:top="1080" w:bottom="1080"/></w:sectPr>'}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="22"/><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>')
});

for (const mode of ["sync", "async", "command"] as const) {
  const convert = async (input: Uint8Array) => {
    const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
    const files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    const output = mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {...result, output, stderr: "stderr" in result ? result.stderr : stderr};
  };
  const glyphs = async (input: Uint8Array) => {
    const result = await convert(input);
    assert.equal(result.exitCode, 0, result.stderr);
    return PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
  };

  it(`fills only the tab gap with dots without moving source text (${mode})`, async () => {
    const section = '<w:sectPr><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr>';
    const dotted = await glyphs(document("Anchor\t123.45", [5760], "", section, ["dot"]));
    const plain = await glyphs(document("Anchor\t123.45", [5760], "", section, ["none"]));
    const omitted = await glyphs(document("Anchor\t123.45", [5760], "", section));
    assert.deepEqual(plain.map(g => [g.unicode, ...g.matrix]), omitted.map(g => [g.unicode, ...g.matrix]));
    const number = dotted.findIndex(g => g.unicode === "1"), dots = dotted.slice(6, number);
    assert.ok(dots.length > 40, "expected a visible dotted fill");
    assert.ok(dots.every(g => g.unicode === "."));
    assert.deepEqual([...dotted.slice(0, 6), ...dotted.slice(number)].map(g => [g.unicode, ...g.matrix]), plain.map(g => [g.unicode, ...g.matrix]));
    assert.equal(dotted[number]!.matrix[4], 360.1);
    const previous = dotted[5]!;
    assert.ok(dots[0]!.matrix[4] >= previous.matrix[4] + previous.advanceWidth - 0.001);
    // Whole-twip counts can put the fractional PDF side bearing past the anchor;
    // the visible dot ink must still stay inside the gap.
    for (const dot of dots) {
      assert.ok(dot.outline);
      assert.ok(dot.outline.segments.every(segment => !("x" in segment) || segment.x <= 360.001));
    }
    assert.ok(dots.every(g => g.baselineY === previous.baselineY && g.fontName === previous.fontName));
  });

  it(`selects each stop's leader and leaves default grid tabs unfilled (${mode})`, async () => {
    const chars = await glyphs(document("A\tB\tC\tD\tE", [4320, 1440, 2880], "", "", ["dot", "dot", "none"]));
    const value = chars.map(g => g.unicode).join("");
    const b = value.indexOf("B"), c = value.indexOf("C"), d = value.indexOf("D");
    assert.ok(b > 2);
    assert.equal(c, b + 1);
    assert.ok(d > c + 2);
    assert.equal(value.slice(d), "DE");
    // With no settings part, Writer continues on its 709-twip default grid.
    assert.deepEqual(chars.filter(g => g.unicode !== ".").map(g => [g.unicode, g.matrix[4]]), [["A", 54.1], ["B", 126.1], ["C", 198.1], ["D", 270.1], ["E", 302.25]]);
  });

  it(`uses the tab run's font and size for its dots (${mode})`, async () => {
    const text = 'A</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="36"/><w:b/></w:rPr><w:tab/></w:r><w:r><w:t>B';
    const chars = await glyphs(document(text, [4320], "", "", ["dot"]));
    const dots = chars.filter(g => g.unicode === ".");
    assert.ok(dots.length > 10);
    assert.ok(dots.every(g => g.fontName === "LiberationMono-Bold" && g.fontSize === 18));
    assert.ok(dots.every(g => Math.abs(g.advanceWidth - 10.8) < 0.001), "spacing preserves the glyph width");
    assert.equal(chars.at(-1)!.matrix[4], 270.1);
    assert.equal(chars.at(-1)!.fontName, "Helvetica");
  });

  it(`leaves gaps smaller than one dot unfilled (${mode})`, async () => {
    const text = 'A</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="36"/></w:rPr><w:tab/></w:r><w:r><w:t>B';
    const chars = await glyphs(document(text, [160], "", "", ["dot"]));
    assert.equal(chars.map(g => g.unicode).join(""), "AB");
    assert.equal(chars.at(-1)!.matrix[4], 62.1);
  });

  it(`fills leading and consecutive tabs and restarts leaders after a line break (${mode})`, async () => {
    const chars = await glyphs(document('\t\tA</w:t><w:br/><w:tab/><w:t>B', [1440, 2880], "", "", ["dot", "dot"]));
    const a = chars.findIndex(g => g.unicode === "A");
    assert.ok(a > 30);
    assert.ok(chars.slice(0, a).every(g => g.unicode === "."));
    assert.ok(chars.slice(a + 1, -1).length > 10);
    assert.ok(chars.slice(a + 1, -1).every(g => g.unicode === "."));
    assert.equal(chars[a]!.matrix[4], 198.1);
    assert.equal(chars.at(-1)!.matrix[4], 126.1);
    // Recorded LibreOffice WASM single spacing for the default Arial 11pt run.
    assert.ok(Math.abs(chars.at(-1)!.baselineY - (chars[a]!.baselineY - 12.65)) < 1e-9);
  });

  it(`clips an out-of-page leader and preserves following text wrapping (${mode})`, async () => {
    const dotted = await glyphs(document("A\tB", [20000], "", "", ["dot"]));
    const plain = await glyphs(document("A\tB", [20000], "", "", ["none"]));
    const dots = dotted.filter(g => g.unicode === ".");
    assert.ok(dots.length > 50);
    assert.ok(dots.every(g => g.matrix[4] >= 54 && g.matrix[4] + g.advanceWidth <= 558.101));
    assert.deepEqual(dotted.filter(g => g.unicode !== ".").map(g => [g.unicode, ...g.matrix]), plain.map(g => [g.unicode, ...g.matrix]));
    assert.ok(Math.abs(dotted.at(-1)!.baselineY - (dotted[0]!.baselineY - 12.65)) < 1e-9);
  });

}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves tabbed source and existing PDF on ${failure}`, async () => {
  const input = document("Left\tRight", [4320], "", "", ["dot"]), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});
