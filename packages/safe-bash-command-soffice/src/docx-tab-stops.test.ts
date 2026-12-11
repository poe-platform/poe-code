import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const document = (text: string, stops = [4320], properties = "", section = "") => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:tabs>${stops.map(position => `<w:tab w:val="left" w:pos="${position}"/>`).join("")}</w:tabs>${properties}</w:pPr><w:r><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r></w:p>${section}</w:body></w:document>`)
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
      assert.equal(chars[0]!.matrix[4], 54);
      const right = chars.find(g => g.unicode === "R")!;
      assert.equal(right.matrix[4], 54 + stop / 20);
      assert.equal(right.baselineY, chars[0]!.baselineY);
      positions.push(right.matrix[4]);
    }
    assert.equal(positions[1]! - positions[0]!, 144);
  });

  it(`keeps ordinary spaces ordinary (${mode})`, async () => {
    const custom = await glyphs(document("Left Right")), plain = await glyphs(document("Left Right", []));
    assert.equal(custom.map(g => g.unicode).join(""), "Left Right");
    for (const [index, glyph] of custom.entries())
      for (const [axis, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - plain[index]!.matrix[axis]!) < 0.001);
  });

  for (const [text, expected] of [["A\tB\tC", [54, 126, 198]], ["\tA\t\tB", [126, 270]]] as const)
    it(`advances successive and leading tabs (${mode}, ${JSON.stringify(text)})`, async () => {
      const chars = await glyphs(document(text, [4320, 1440, 2880]));
      assert.equal(chars.map(g => g.unicode).join(""), text.split("\t").join(""));
      assert.deepEqual(chars.map(g => g.matrix[4]), expected);
      assert.equal(new Set(chars.map(g => g.baselineY)).size, 1);
    });

  it(`measures stops from the margin independently of paragraph indents (${mode})`, async () => {
    const chars = await glyphs(document("Left\tRight", [4320], '<w:ind w:left="720" w:firstLine="360"/>', '<w:sectPr><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr>'));
    assert.equal(chars[0]!.matrix[4], 126);
    assert.equal(chars.find(g => g.unicode === "R")!.matrix[4], 288);
  });

  it(`wraps text after a stop without losing words or resetting continuation indents (${mode})`, async () => {
    const text = "Left\t" + "word ".repeat(35) + "End";
    const chars = await glyphs(document(text, [8640], '<w:ind w:left="720" w:firstLine="360"/>'));
    assert.equal(chars.map(g => g.unicode).join("").split(" ").join(""), text.split("\t").join("").split(" ").join(""));
    assert.equal(chars.find(g => g.unicode === "w")!.matrix[4], 486);
    const secondLine = chars.find(g => g.baselineY < chars[0]!.baselineY)!;
    assert.equal(secondLine.matrix[4], 90);
    assert.ok(chars.every(g => g.matrix[4] < 558));
  });

  it(`keeps styles across tabs and resets stops at a hard line break (${mode})`, async () => {
    const chars = await glyphs(document('Left</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:tab/><w:t>Right</w:t><w:br/><w:tab/><w:t>Again'));
    assert.equal(chars.map(g => g.unicode).join(""), "LeftRightAgain");
    for (const letter of ["R", "A"]) {
      const glyph = chars.find(g => g.unicode === letter)!;
      assert.equal(glyph.matrix[4], 270);
      assert.equal(glyph.fontName, "Helvetica-Bold");
    }
    assert.equal(chars.find(g => g.unicode === "A")!.baselineY, chars[0]!.baselineY - 15);
  });

  it(`wraps a word that cannot fit after a tab (${mode})`, async () => {
    const chars = await glyphs(document("Left\tRight", [10000]));
    assert.equal(chars.map(g => g.unicode).join(""), "LeftRight");
    const right = chars.find(g => g.unicode === "R")!;
    assert.equal(right.matrix[4], 54);
    assert.equal(right.baselineY, chars[0]!.baselineY - 15);
  });

  it(`skips passed stops and continues on the default grid (${mode})`, async () => {
    const chars = await glyphs(document("Left\tRight\tEnd", [20, 1440]));
    assert.equal(chars.find(g => g.unicode === "R")!.matrix[4], 126);
    assert.equal(chars.find(g => g.unicode === "E")!.matrix[4], 162);
  });

  for (const position of ["", "NaN", "1.5", "9007199254740992"]) it(`rejects invalid stop position atomically (${mode}, ${position})`, async () => {
    const result = await convert(createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document><w:body><w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="${position}"/></w:tabs></w:pPr><w:r><w:t>Left</w:t><w:tab/><w:t>Right</w:t></w:r></w:p></w:body></w:document>`)}));
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("DOCX tab stops"), result.stderr);
  });

  it(`rejects excessive stop metadata atomically (${mode})`, async () => {
    const result = await convert(document("Left\tRight", Array.from({length: 65}, (_, i) => (i + 1) * 20)));
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("DOCX tab stops"), result.stderr);
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves tabbed source and existing PDF on ${failure}`, async () => {
  const input = document("Left\tRight"), previous = Uint8Array.of(1, 2, 3);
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
