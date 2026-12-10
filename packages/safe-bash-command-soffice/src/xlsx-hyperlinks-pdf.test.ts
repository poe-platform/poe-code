import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

for (const route of ["bytes", "file", "command"]) it(`prints XLSX hyperlinks with their font and borders (${route})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Hyperlink targets must not be fetched"); });
  let reference: Uint8Array | undefined;
  for (const target of [undefined, "https://example.invalid/private", "https://example.test/a?x=1&y=2#part"]) {
    const links = target !== undefined;
    const parts = {
      ...xlsxMetadata("Offering"),
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><cols><col min="1" max="2" width="25" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>https://literal.test/</t></is></c><c r="B1" t="inlineStr"><is><t>Value</t></is></c></row><row r="2"><c r="A2" s="1" t="inlineStr"><is><t>Internal link</t></is></c><c r="B2"><v>42</v></c></row><row r="3"><c r="A3" s="1" t="inlineStr"><is><t>External link</t></is></c></row></sheetData>${links ? '<hyperlinks><hyperlink ref="A2" location="Offering!$B$2" tooltip="Jump to value"/><hyperlink ref="A3" r:id="external"/><hyperlink ref="B3" location="Offering!$B$2"/></hyperlinks>' : ""}</worksheet>`,
      "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="external" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target?.replaceAll("&", "&amp;") ?? "https://example.invalid/private"}" TargetMode="External"/></Relationships>`,
      "xl/styles.xml": '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><sz val="11"/><name val="Calibri"/><b/><u/><color rgb="FF0000FF"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="2"><border/><border><bottom style="thin"><color rgb="FF0000FF"/></bottom></border></borders><cellXfs count="2"><xf fontId="0" fillId="0" borderId="0" numFmtId="0"/><xf fontId="1" fillId="0" borderId="1" numFmtId="0"/></cellXfs></styleSheet>'
    };
    const bytes = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
    let output: Uint8Array;
    if (route !== "bytes") {
      const filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/input.xlsx", bytes);
      let stderr = "";
      const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const result = route === "file" ? await runSofficeFileCli(args, { filesystem:filesystem, ...io }) :
        await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs:filesystem,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
      assert.equal(result.exitCode, 0, stderr);
      output = await readFuseFile(filesystem, "/out/input.pdf");
    } else {
      const files = new Map([["/input.xlsx", bytes]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/out/input.pdf")!;
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const text = pdf.extractText();
    for (const value of ["https://literal.test/", "Value", "Internal link", "External link", "42"]) assert.ok(text.includes(value), text);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.ok(display.glyphs.some(glyph => glyph.unicode === "I" && glyph.fontName?.includes("Bold")), "hyperlink keeps its bold font");
    assert.deepEqual(display.annotations.map(annotation => annotation.uri), target ? [target] : []);
    if (target) {
      const rect = display.annotations[0]!.rect;
      const label = display.glyphs.find(glyph => glyph.unicode === "E")!;
      assert.ok(label.bbox[0] >= rect[0] && label.bbox[2] <= rect[2] && label.bbox[1] >= rect[1] && label.bbox[3] <= rect[3], "annotation covers the linked label");
    }
    const picture = pdf.renderPageToPng(0, { scale: 0.5 });
    if (reference) assert.deepEqual(picture, reference, "hyperlink metadata leaves font, color, underline and border painting unchanged");
    reference = picture;
  }
  assert.equal(fetch.mock.callCount(), 0);
});
