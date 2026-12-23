import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const document = (text: string, stops = [4320], properties = "", section = "", alignment: string | readonly string[] = "left") => createStoredZipArchive({
  "word/settings.xml": new TextEncoder().encode('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/></w:settings>'),
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:tabs>${stops.map((position, index) => `<w:tab w:val="${typeof alignment === "string" ? alignment : alignment[index]}" w:pos="${position}"/>`).join("")}</w:tabs>${properties}</w:pPr><w:r><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r></w:p>${section || '<w:sectPr><w:pgMar w:left="1080" w:right="1080" w:top="1080" w:bottom="1080"/></w:sectPr>'}</w:body></w:document>`),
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

  it(`positions explicit 3in and 5in left stops in PDF (${mode})`, async () => {
    const positions = [];
    for (const stop of [4320, 7200]) {
      const chars = await glyphs(document("Left\tRight", [stop]));
      assert.equal(chars.map(g => g.unicode).join(""), "LeftRight");
      assert.equal(chars[0]!.matrix[4], 54.1);
      const right = chars.find(g => g.unicode === "R")!;
      assert.equal(right.matrix[4], 54.1 + stop / 20);
      assert.equal(right.baselineY, chars[0]!.baselineY);
      positions.push(right.matrix[4]);
    }
    assert.equal(positions[1]! - positions[0]!, 144);
  });

  for (const alignment of ["right", "center", "decimal"]) {
    for (const split of [false, true]) it(`aligns ${alignment} tabs across ${split ? "styled runs" : "one run"} (${mode})`, async () => {
      const number = split ? '12</w:t></w:r><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>3.45' : "123.45";
      const chars = await glyphs(document(`Anchor\t${number}`, [5760], "", '<w:sectPr><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr>', alignment));
      const digits = chars.slice(6), first = digits[0]!, last = digits.at(-1)!;
      const right = last.matrix[4] + last.advanceWidth;
      const anchor = alignment === "right" ? right : alignment === "center" ? (first.matrix[4] + right) / 2 : digits.find(g => g.unicode === ".")!.matrix[4];
      // Whole-twip rounding followed by integer halving can shift the raw
      // glyph midpoint by up to three quarters of a twip.
      assert.ok(Math.abs(anchor - 360.1) < (alignment === "center" ? 0.0376 : 0.02), `${alignment} anchor ${anchor}`);
      assert.equal(chars.map(g => g.unicode).join(""), "Anchor123.45");
      assert.equal(new Set(chars.map(g => g.baselineY)).size, 1);
    });

    it(`measures all words up to the next tab or hard break (${mode}, ${alignment})`, async () => {
      const chars = await glyphs(document('A\t12 3.45\t67.89</w:t><w:br/><w:t>B\t42', [2880, 5760], "", "", alignment));
      const first = chars.slice(1, 8), second = chars.slice(8, 13), third = chars.slice(14);
      for (const [span, stop] of [[first, 198], [second, 342], [third, 198]] as const) {
        const start = span[0]!.matrix[4], end = span.at(-1)!.matrix[4] + span.at(-1)!.advanceWidth;
        const anchor = alignment === "center" ? (start + end) / 2 : alignment === "decimal" ? span.find(g => g.unicode === " " || g.unicode === ".")?.matrix[4] ?? end : end;
        assert.ok(Math.abs(anchor - (stop + 0.1)) < (alignment === "right" ? 0.0251 : 0.02), `${alignment} anchor ${anchor}, expected ${stop}`);
      }
      assert.equal(new Set(chars.slice(0, 13).map(g => g.baselineY)).size, 1);
      assert.ok(third[0]!.baselineY < chars[0]!.baselineY);
      assert.equal(new Set(chars.slice(13).map(g => g.baselineY)).size, 1);
    });

    it(`bounds oversized ${alignment} spans and stops without losing text (${mode})`, async () => {
      const text = "Anchor\t" + "W".repeat(120) + "\tEnd";
      const chars = await glyphs(document(text, [-1440, 720, 999999], "", "", alignment));
      assert.equal(chars.map(g => g.unicode).join(""), text.split("\t").join(""));
      assert.ok(chars.every(g => Number.isFinite(g.matrix[4]) && g.matrix[4] >= 54 && g.matrix[4] < 558));
    });
  }

  it(`mixes stop alignments and continues on the half-inch grid (${mode})`, async () => {
    const chars = await glyphs(document("A\tB\tC\tD.5\tE", [1440, 2880, 5760], "", "", ["left", "center", "decimal"]));
    const at = (letter: string) => chars.find(g => g.unicode === letter)!;
    assert.equal(at("B").matrix[4], 126.1);
    assert.equal(at("C").matrix[4], 194.15);
    assert.ok(Math.abs(at(".").matrix[4] - 342.1) < 0.02);
    assert.equal(at("E").matrix[4], 378.1);
    assert.equal(new Set(chars.map(g => g.baselineY)).size, 1);
  });

  it(`advances empty aligned spans to the next stop (${mode})`, async () => {
    const chars = await glyphs(document("A\t\tB", [2880, 5760], "", "", ["right", "decimal"]));
    const last = chars.at(-1)!;
    assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - 342.1) < 0.02);
    assert.equal(last.baselineY, chars[0]!.baselineY);
  });

  it(`keeps ordinary spaces ordinary (${mode})`, async () => {
    const custom = await glyphs(document("Left Right")), plain = await glyphs(document("Left Right", []));
    assert.equal(custom.map(g => g.unicode).join(""), "Left Right");
    for (const [index, glyph] of custom.entries())
      for (const [axis, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - plain[index]!.matrix[axis]!) < 0.001);
  });

  for (const [text, expected] of [["A\tB\tC", [54.1, 126.1, 198.1]], ["\tA\t\tB", [126.1, 270.1]]] as const)
    it(`advances successive and leading tabs (${mode}, ${JSON.stringify(text)})`, async () => {
      const chars = await glyphs(document(text, [4320, 1440, 2880]));
      assert.equal(chars.map(g => g.unicode).join(""), text.split("\t").join(""));
      assert.deepEqual(chars.map(g => g.matrix[4]), expected);
      assert.equal(new Set(chars.map(g => g.baselineY)).size, 1);
    });

  it(`measures stops from the margin independently of paragraph indents (${mode})`, async () => {
    const chars = await glyphs(document("Left\tRight", [4320], '<w:ind w:left="720" w:firstLine="360"/>', '<w:sectPr><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr>'));
    assert.equal(chars[0]!.matrix[4], 126.1);
    assert.equal(chars.find(g => g.unicode === "R")!.matrix[4], 288.1);
  });

  it(`wraps text after a stop without losing words or resetting continuation indents (${mode})`, async () => {
    const text = "Left\t" + "word ".repeat(35) + "End";
    const chars = await glyphs(document(text, [8640], '<w:ind w:left="720" w:firstLine="360"/>'));
    assert.equal(chars.map(g => g.unicode).join("").split(" ").join(""), text.split("\t").join("").split(" ").join(""));
    assert.equal(chars.find(g => g.unicode === "w")!.matrix[4], 486.1);
    const secondLine = chars.find(g => g.baselineY < chars[0]!.baselineY)!;
    assert.equal(secondLine.matrix[4], 90.1);
    assert.ok(chars.every(g => g.matrix[4] < 558));
  });

  it(`keeps styles across tabs and resets stops at a hard line break (${mode})`, async () => {
    const chars = await glyphs(document('Left</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:tab/><w:t>Right</w:t><w:br/><w:tab/><w:t>Again'));
    assert.equal(chars.map(g => g.unicode).join(""), "LeftRightAgain");
    for (const letter of ["R", "A"]) {
      const glyph = chars.find(g => g.unicode === letter)!;
      assert.equal(glyph.matrix[4], 270.1);
      assert.equal(glyph.fontName, "Helvetica-Bold");
    }
    assert.ok(chars.find(g => g.unicode === "A")!.baselineY < chars[0]!.baselineY);
  });

  it(`wraps a word that cannot fit after a tab (${mode})`, async () => {
    const chars = await glyphs(document("Left\tRight", [10000]));
    assert.equal(chars.map(g => g.unicode).join(""), "LeftRight");
    const right = chars.find(g => g.unicode === "R")!;
    assert.equal(right.matrix[4], 54.1);
    assert.ok(right.baselineY < chars[0]!.baselineY);
  });

  it(`skips passed stops and continues on the default grid (${mode})`, async () => {
    const chars = await glyphs(document("Left\tRight\tEnd", [20, 1440]));
    assert.equal(chars.find(g => g.unicode === "R")!.matrix[4], 126.1);
    assert.equal(chars.find(g => g.unicode === "E")!.matrix[4], 162.1);
  });

  for (const alignment of ["left", "right", "center", "decimal"]) for (const position of ["", "NaN", "1.5", "9007199254740992"]) it(`rejects invalid stop position atomically (${mode}, ${alignment}, ${position})`, async () => {
    const result = await convert(createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document><w:body><w:p><w:pPr><w:tabs><w:tab w:val="${alignment}" w:pos="${position}"/></w:tabs></w:pPr><w:r><w:t>Left</w:t><w:tab/><w:t>Right</w:t></w:r></w:p></w:body></w:document>`)}));
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("DOCX tab stops"), result.stderr);
  });

  it(`rejects excessive stop metadata atomically (${mode})`, async () => {
    const result = await convert(document("Left\tRight", Array.from({length: 65}, (_, i) => (i + 1) * 20)));
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("DOCX tab stops"), result.stderr);
  });
}

for (const alignment of ["left", "right", "center", "decimal"]) for (const failure of ["output limit", "cancellation"] as const) it(`preserves ${alignment}-tabbed source and existing PDF on ${failure}`, async () => {
  const input = document("Left\tRight", [4320], "", "", alignment), previous = Uint8Array.of(1, 2, 3);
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
