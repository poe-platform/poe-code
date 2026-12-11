import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (body: string, styles = "") => createStoredZipArchive({"word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`),"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    const output = mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  }

  it(`paints the supplied Normal-style fixture red (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/inherited-font-color.docx", import.meta.url)));
    const result = await convert(input);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    const glyphs = Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs).flat();
    assert.ok(glyphs.length > 0);
    assert.ok(glyphs.every(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
  });

  it(`inherits DOCX color with style precedence and decorated spaces (${mode})`, async () => {
    const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:color w:val="00FF00"/></w:rPr></w:rPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:sz w:val="36"/><w:color w:val="FF0000"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="20"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Plain"/>' +
      '<w:style w:type="character" w:styleId="Blue"><w:rPr><w:color w:val="0000FF"/></w:rPr></w:style>' +
      '<w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="Blue"/></w:style>';
    const result = await convert(document(`<w:p>${run("Red Words", '<w:u/><w:strike/>')}</w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("Inherited")}${run("Black", '<w:color w:val="000000"/>')}${run("Auto", '<w:color w:val="auto"/>')}${run("Blue", '<w:rStyle w:val="Derived"/>')}${run("After")}</w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Plain"/></w:pPr>${run("Defaults")}</w:p>`, styles));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const baseline = await convert(document(`<w:p>${run("Auto", '<w:color w:val="auto"/>')}</w:p>`));
    assert.equal(baseline.exitCode, 0, baseline.stderr);
    const auto = PdfDocument.load(baseline.output).getPage(0).evaluateDisplayList().glyphs[0]!.color;
    const expected = [["Red WordsInherited", [255, 0, 0]], ["Black", [0, 0, 0]], ["Auto", [auto.r, auto.g, auto.b].map(c => Math.round(c * 255))],
      ["Blue", [0, 0, 255]], ["After", [255, 0, 0]], ["Defaults", [0, 255, 0]]] as const;
    assert.deepEqual(display.glyphs.map(g => [g.unicode, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))]),
      expected.flatMap(([text, color]) => Array.from(text).map(c => [c, color])));
    assert.ok(display.glyphs.slice(0, 9).every(g => g.fontSize === 18));
    assert.ok(display.glyphs.slice(9, 36).every(g => g.fontSize === 10));
    assert.equal(display.paths.length, 6, "underline and strike cover both words and the space");
    assert.ok(display.paths.every(path => path.strokeColor?.r === 1 && path.strokeColor.g === 0 && path.strokeColor.b === 0));
  });

}
