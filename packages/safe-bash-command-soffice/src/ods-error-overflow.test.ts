import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

for (const route of ["sdk", "command"]) for (const width of [0.38, 1.4]) {
  it(`fits styled cached and calculated errors in ${width}in columns (${route})`, async () => {
    const rows = [
      '<table:table-cell table:formula="of:=1/0"/>',
      '<table:table-cell table:formula="of:=1+&quot;text&quot;"/>',
      ...[["1/0", "#DIV/0!"], ["1+&quot;text&quot;", "#VALUE!"]].map(([formula, error]) => `<table:table-cell table:formula="of:=${formula}" office:value-type="string" office:string-value="" calcext:value-type="error"><text:p>${error}</text:p></table:table-cell>`),
      '<table:table-cell office:value-type="string"><text:p>#VALUE!</text:p></table:table-cell>'
    ];
    const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
      xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"
      xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0">
      <office:automatic-styles>
        <style:style style:name="Column" style:family="table-column"><style:table-column-properties style:column-width="${width}in"/></style:style>
        <style:style style:name="Error" style:family="table-cell">
          <style:table-cell-properties fo:background-color="#00ff00" style:vertical-align="middle"/>
          <style:paragraph-properties fo:text-align="center"/>
          <style:text-properties fo:font-family="Bitstream Charter" fo:font-size="10pt" fo:font-weight="bold" fo:font-style="italic"/>
        </style:style>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Errors">
        <table:table-column table:style-name="Column" table:default-cell-style-name="Error" table:number-columns-repeated="3"/>
        ${rows.map(cell => `<table:table-row>${cell}</table:table-row>`).join("")}
      </table:table></office:spreadsheet></office:body></office:document-content>`) });
    const before = input.slice();
    const previous = new TextEncoder().encode("previous output");
    const files = new Map([["/input.ods", input], ["/out/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    await mkdirFusePath(fs, "/out");
    await writeFuseFile(fs, "/out/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    assert.deepEqual(route === "sdk" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), before);
    const pdf = PdfDocument.load(route === "sdk" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const lines = new Map<number, string>();
    for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    assert.deepEqual([...lines.values()], width === 0.38 ? ["###", "###", "###", "###", "#VALUE!"]
      : ["#DIV/0!", "#VALUE!", "#DIV/0!", "#VALUE!", "#VALUE!"]);
  });
}
