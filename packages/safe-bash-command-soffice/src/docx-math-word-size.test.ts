import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (properties: string, text = "x") => `<m:r>${properties}<m:t>${text}</m:t></m:r>`;
const archive = (equation: string, namespaces = "") => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  `<w:document xmlns:w="${word}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ${namespaces}><w:body><w:p>` +
  `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const) {
  const convert = async (input: Uint8Array) => {
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
      assert.equal(pdf.pageCount, 1);
      return pdf.getPage(0).evaluateDisplayList();
    } finally { await fs.destroy(); }
  };

  it(`keeps the supplied Word-sized fraction identical to its unstyled control (${mode})`, async () => {
    const displays = [];
    for (const sample of ["plain", "run12", "run24", "paragraph24"]) {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-run-word-size/math-authored-size-${sample}.docx`, import.meta.url)));
      const display = await convert(input);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "12");
      assert.equal(display.paths.length, 1);
      // Recorded from @matbee/libreoffice-converter@2.7.2's actual WASM PDFs.
      // Keep the established sub-0.1pt rounding difference out of this size fix.
      for (const [index, glyph] of display.glyphs.entries()) {
        assert.equal(glyph.fontSize, 12);
        assert.equal(glyph.fontName, "LiberationSerif");
        assert.ok(Math.abs(glyph.matrix[4] - [91.25, 91.3][index]!) < 0.1);
        assert.ok(Math.abs(792 - glyph.baselineY - [82.75, 97.85][index]!) < 0.1);
      }
      displays.push(display);
    }
    for (const display of displays.slice(1)) assert.deepEqual(display, displays[0]);
  });

  for (const size of [24, 48])
  it(`keeps standalone math and nor/lit/sty semantics with Word half-point size ${size} (${mode})`, async () => {
    const math = ["", "<m:nor/>", "<m:lit/>", '<m:sty m:val="bi"/>'];
    const control = await convert(archive(math.map(style => run(`<m:rPr>${style}</m:rPr>`)).join("")));
    for (const properties of [
      `<w:rPr><w:sz w:val="${size}"/></w:rPr>`,
      `<alias:rPr><alias:sz alias:val="${size}"/></alias:rPr>`,
      `<rPr xmlns="${word}"><sz w:val="${size}"/></rPr>`,
      `<w:rPr xmlns:w="http://purl.oclc.org/ooxml/wordprocessingml/main"><w:sz w:val="${size}"/></w:rPr>`,
      `<m:rPr xmlns:w="urn:foreign"/><m:rPr xmlns:w="urn:foreign"></m:rPr><w:rPr><w:sz w:val="${size}"/></w:rPr>`,
      `<w:rPr><w:sz w:val="${size}" xmlns:w="${word.replace("main", "ma&#105;n")}"/></w:rPr>`
    ]) {
      const display = await convert(archive(math.map(style => run(`<m:rPr>${style}</m:rPr>${properties}`)).join(""), `xmlns:alias="${word}"`));
      assert.deepEqual(display, control);
      assert.deepEqual(display.glyphs.map(glyph => glyph.fontName), ["LiberationSerif-Italic", "LiberationSerif", "LiberationSerif", "LiberationSerif-Italic"]);
      assert.ok(display.glyphs.every(glyph => glyph.fontSize === 12));
    }
  });
}

for (const [failure, properties] of [
  ["math size", '<m:rPr><m:sz m:val="48"/></m:rPr>'],
  ["Word size inside math properties", '<m:rPr><w:sz w:val="48"/></m:rPr>'],
  ["math size inside Word properties", '<w:rPr><m:sz w:val="48"/></w:rPr>'],
  ["rebound Word prefix", '<w:rPr xmlns:w="urn:foreign"><w:sz w:val="48"/></w:rPr>'],
  ["foreign size attribute", '<w:rPr><w:sz m:val="48"/></w:rPr>'],
  ["unqualified size attribute", '<w:rPr><w:sz val="48"/></w:rPr>'],
  ["missing size", '<w:rPr><w:sz/></w:rPr>'],
  ["invalid size", '<w:rPr><w:sz w:val="large"/></w:rPr>'],
  ["zero size", '<w:rPr><w:sz w:val="0"/></w:rPr>'],
  ["nested content", '<w:rPr><w:sz w:val="48"><m:t>lost</m:t></w:sz></w:rPr>'],
  ["property text", '<w:rPr><w:sz w:val="48">lost</w:sz></w:rPr>'],
  ["unknown Word property", '<w:rPr><w:sz w:val="48"/><w:unknown/></w:rPr>'],
  ["unknown math content", '<w:rPr><w:sz w:val="48"/></w:rPr><m:unknown/>'],
  ["output limit", '<w:rPr><w:sz w:val="48"/></w:rPr>'],
  ["cancel publication", '<w:rPr><w:sz w:val="48"/></w:rPr>']
]) it(`preserves source and previous output on Word-sized math ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel equation publication"));
    return backing.publish!(...args);
  }};
  const input = archive(run(properties!)), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const convert = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "output limit" || failure === "cancel publication") await assert.rejects(convert);
    else {
      assert.equal((await convert()).exitCode, 1);
      assert.ok(stderr.includes("Unsupported DOCX equation") || stderr.includes("Invalid DOCX run size"), stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await backing.destroy(); }
});
