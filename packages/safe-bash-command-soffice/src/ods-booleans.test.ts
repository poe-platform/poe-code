import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, createSofficeCommand, runSofficeCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function fixture(style: string, kind = "boolean", alignment = ""): Uint8Array {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
      <office:automatic-styles>
        <number:text-style style:name="text"><number:text-content/></number:text-style>
        <number:number-style style:name="decimal"><number:number number:decimal-places="2" number:min-integer-digits="1"/></number:number-style>
        <number:boolean-style style:name="logical"><number:boolean/></number:boolean-style>
        ${["text", "decimal", "logical"].map(name => `<style:style style:name="${name}" style:family="table-cell" style:data-style-name="${name}">${alignment ? `<style:paragraph-properties fo:text-align="${alignment}"/>` : ""}</style:style>`).join("")}
        <style:style style:name="Default" style:family="table-cell"/>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Flags">
      <table:table-column table:default-cell-style-name="text"/>
      ${[true, false].map(value => `<table:table-row><table:table-cell ${style === "text" ? "" : `table:style-name="${style}"`} office:value-type="${kind}" ${kind === "boolean" ? `office:boolean-value="${value}"` : `office:value="${Number(value)}"`}><text:p>${String(value).toUpperCase()}</text:p></table:table-cell></table:table-row>`).join("")}
      ${["true", "false", "00123", "=1+1"].map(value => `<table:table-row><table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell></table:table-row>`).join("")}
      </table:table></office:spreadsheet></office:body></office:document-content>`)
  });
}

for (const route of ["buffered", "command"]) for (const style of ["text", "decimal", "Default", "logical"]) for (const kind of ["boolean", "float"]) {
  it(`honors ${style} ODS ${kind} formatting through ${route} PDF, CSV and reopened XLSX`, async () => {
    const numeric = kind === "float" || style === "text" || style === "decimal";
    const csv = `${numeric ? "1\n0" : "TRUE\nFALSE"}\ntrue\nfalse\n00123\n=1+1\n`;
    for (const format of ["csv", "pdf", "xlsx"]) {
      const bytes = fixture(style, kind), files = new Map([["/flags.ods", bytes]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/flags.ods", bytes);
      const args = ["--convert-to", format, "/flags.ods"];
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "command failed");
      const output = route === "buffered" ? files.get(`/flags.${format}`)! : await readFuseFile(fs, `/flags.${format}`);
      if (format === "csv") assert.equal(new TextDecoder().decode(output), csv);
      else if (format === "pdf") {
        const pdf = PdfDocument.load(output), text = pdf.extractText();
        if (numeric) {
          const words = pdf.extractPages()[0]!.blocks.flatMap(block => block.lines.flatMap(line => line.words));
          const reference = words.find(word => word.text === "true")!;
          for (const value of style === "decimal" ? ["1.00", "0.00"] : ["1", "0"]) {
            const word = words.find(word => word.text === value)!;
            if (style === "text") assert.ok(Math.abs(word.bbox[0] - reference.bbox[0]) < 0.1, "Text format aligns numbers with literal text");
            else assert.ok(word.bbox[0] > reference.bbox[0] + 10, "ordinary numbers remain right aligned");
          }
        }
        for (const value of style === "decimal" ? ["1.00", "0.00"] : numeric ? ["1", "0"] : ["TRUE", "FALSE"]) assert.ok(text.includes(value), text);
        if (numeric) assert.ok(!text.includes("TRUE") && !text.includes("FALSE"), text);
      } else {
        const book = XLSX.read(output, { type: "array", cellNF: true }), sheet = book.Sheets.Flags!;
        assert.deepEqual([sheet.A1!.t, sheet.A1!.v, sheet.A2!.t, sheet.A2!.v], numeric ? ["n", 1, "n", 0] : ["b", true, "b", false]);
        if (style === "text" || style === "decimal") assert.equal(sheet.A1!.z, style === "text" ? "@" : "0.00");
        for (const [index, value] of ["true", "false", "00123", "=1+1"].entries()) {
          assert.equal(sheet[`A${index + 3}`]!.t, "s");
          assert.equal(sheet[`A${index + 3}`]!.v, value);
          assert.equal(sheet[`A${index + 3}`]!.f, undefined);
        }
        const reopened = new Map([["/saved.xlsx", output]]);
        assert.equal((await runSofficeCli(["--convert-to", "csv", "/saved.xlsx"], reopened)).exitCode, 0);
        assert.equal(new TextDecoder().decode(reopened.get("/saved.csv")), csv);
      }
    }
  });
}

for (const alignment of ["start", "center", "end"]) {
  it(`preserves explicit ${alignment} alignment on text-formatted numeric cells`, async () => {
    const files = new Map([["/flags.ods", fixture("text", "float", alignment)]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/flags.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const words = PdfDocument.load(files.get("/flags.pdf")!).extractPages()[0]!.blocks.flatMap(block => block.lines.flatMap(line => line.words));
    const number = words.find(word => word.text === "1")!, text = words.find(word => word.text === "true")!;
    const anchor = (box: readonly number[]) => alignment === "start" ? box[0]! : alignment === "end" ? box[2]! : (box[0]! + box[2]!) / 2;
    assert.ok(Math.abs(anchor(number.bbox) - anchor(text.bbox)) < 0.1, "explicit alignment wins");
  });
}
