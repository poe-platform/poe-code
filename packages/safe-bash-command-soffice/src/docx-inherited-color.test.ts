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
  async function convert(input: Uint8Array, format = "pdf") {
    const previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", format, "--outdir", "/", "/doc.docx"];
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

  for (const name of ["basic", "outline-disabled"]) it(`converts the supplied themed heading ${name} (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/theme-${name}.docx`, import.meta.url)));
    const result = await convert(input, name === "outline-disabled" ? 'pdf:writer_pdf_Export:{"ExportBookmarks":{"type":"boolean","value":"false"}}' : "pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.filter(g => [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255)).join(",") === "54,95,145").map(g => g.unicode).join(""), "Heading marker");
  });

  for (const themed of [true, false]) it(`uses the authored RGB fallback for theme colors (${mode}, theme: ${themed})`, async () => {
    const entries = {
      "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Inherited Words", '<w:u w:val="single"/><w:strike/>')}${run("Black", '<w:color w:val="000000"/>')}${run("Auto", '<w:color w:val="auto"/>')}${run("Direct", '<w:color w:val="112233" w:themeColor="accent2" w:themeTint="80"/>')}${run("After")}</w:p></w:body></w:document>`),
      "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:color w:val="365F91" w:themeColor="accent1" w:themeShade="BF"/></w:rPr></w:style></w:styles>'),
      ...(themed ? {
        "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/custom.xml"/></Relationships>'),
        "word/theme/custom.xml": encode('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Custom"><a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:sysClr val="windowText" lastClr="00FF00"/></a:accent2></a:clrScheme></a:themeElements></a:theme>')
      } : {})
    };
    const result = await convert(createStoredZipArchive(entries));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const expected = [["Inherited Words", [54, 95, 145]], ["BlackAuto", [0, 0, 0]], ["Direct", [17, 34, 51]], ["After", [54, 95, 145]]] as const;
    assert.deepEqual(display.glyphs.flatMap(g => Array.from(g.unicode).map(char => [char, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))])),
      expected.flatMap(([text, color]) => Array.from(text).map(c => [c, color])));
    for (const glyph of display.glyphs.slice(0, 15)) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = display.paths.filter(path => {
        const [start, end] = path.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        return start.x < middle && end.x > middle;
      });
      assert.equal(strokes.length, 2, `underline and strike cover ${JSON.stringify(glyph.unicode)}`);
    }
    assert.ok(display.paths.every(path => [path.strokeColor?.r, path.strokeColor?.g, path.strokeColor?.b].map(c => Math.round(c! * 255)).join(",") === "54,95,145"));
  });

  it(`inherits DOCX color with style precedence and decorated spaces (${mode})`, async () => {
    const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:color w:val="00FF00"/></w:rPr></w:rPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="36"/><w:color w:val="FF0000"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="20"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Plain"/>' +
      '<w:style w:type="character" w:styleId="Blue"><w:name w:val="Blue"/><w:rPr><w:color w:val="0000FF"/></w:rPr></w:style>' +
      '<w:style w:type="character" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Blue"/></w:style>';
    const result = await convert(document(`<w:p>${run("Red Words", '<w:u w:val="single"/><w:strike/>')}</w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("Inherited")}${run("Black", '<w:color w:val="000000"/>')}${run("Auto", '<w:color w:val="auto"/>')}${run("Blue", '<w:rStyle w:val="Derived"/>')}${run("After")}</w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Plain"/></w:pPr>${run("Defaults")}</w:p>`, styles));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const baseline = await convert(document(`<w:p>${run("Auto", '<w:color w:val="auto"/>')}</w:p>`));
    assert.equal(baseline.exitCode, 0, baseline.stderr);
    const auto = PdfDocument.load(baseline.output).getPage(0).evaluateDisplayList().glyphs[0]!.color;
    const expected = [["Red WordsInherited", [255, 0, 0]], ["Black", [0, 0, 0]], ["Auto", [auto.r, auto.g, auto.b].map(c => Math.round(c * 255))],
      ["Blue", [0, 0, 255]], ["After", [255, 0, 0]], ["Defaults", [0, 255, 0]]] as const;
    assert.deepEqual(display.glyphs.flatMap(g => Array.from(g.unicode).map(char => [char, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))])),
      expected.flatMap(([text, color]) => Array.from(text).map(c => [c, color])));
    assert.ok(display.glyphs.slice(0, 9).every(g => g.fontSize === 18));
    assert.ok(display.glyphs.slice(9, 36).every(g => g.fontSize === 10));
    for (const glyph of display.glyphs.slice(0, 9)) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = display.paths.filter(path => {
        const [start, end] = path.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        return start.x < middle && end.x > middle;
      });
      assert.equal(strokes.length, 2, `underline and strike cover ${JSON.stringify(glyph.unicode)}`);
    }
    assert.ok(display.paths.every(path => path.strokeColor?.r === 1 && path.strokeColor.g === 0 && path.strokeColor.b === 0));
  });

}
