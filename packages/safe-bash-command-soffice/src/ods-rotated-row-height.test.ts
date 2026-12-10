import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

function workbook(angle: number, height: number, optimal: boolean, wrap = false, merged = false): Uint8Array {
  return createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
    <office:automatic-styles>
      <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="${height}pt" style:use-optimal-row-height="${optimal}"/></style:style>
      <style:style style:name="cell" style:family="table-cell"><style:table-cell-properties style:rotation-angle="${angle}" fo:wrap-option="${wrap ? "wrap" : "no-wrap"}"/><style:text-properties fo:font-family="Arial" fo:font-size="11pt"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data">
      ${Array.from({ length: 9 }, (_, i) => `<table:table-row${i === 4 ? ' table:style-name="row"' : ""}><table:table-cell${i === 4 ? ' table:style-name="cell"' : ""} office:value-type="string"${i === 4 && merged ? ' table:number-columns-spanned="2"' : ""}><text:p>Test ${i + 1}${i === 4 && wrap ? " with a long wrapped label" : ""}</text:p></table:table-cell></table:table-row>`).join("")}
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
}

async function convert(input: Uint8Array, command = false) {
  const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.ods"];
  const result = command ? await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  }) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
  return command ? readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!;
}

for (const angle of [90, -90, 45, -45]) {
  it(`fits automatic rotated ODS rows independently of saved height (${angle})`, async () => {
    const short = await convert(workbook(angle, 12.64, true));
    const tall = await convert(workbook(angle, 60, true));
    assert.deepEqual(short, tall, "automatic height must depend on content");
    assert.deepEqual(await convert(workbook(angle, 12.64, true), true), short, "command and async PDFs match");
    const glyphs = PdfDocument.load(short).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), Array.from({ length: 9 }, (_, i) => `Test ${i + 1}`).join(""));
    const before = glyphs.slice(18, 24), rotated = glyphs.slice(24, 30), after = glyphs.slice(30, 36);
    const ys = (items: typeof glyphs) => items.flatMap(g => g.outline?.segments.flatMap(s => "y" in s ? [s.y] : []) ?? []);
    assert.ok(Math.max(...ys(rotated)) < Math.min(...ys(before)), "rotation must not overlap preceding row");
    assert.ok(Math.min(...ys(rotated)) > Math.max(...ys(after)), "rotation must not overlap following row");
  });
  it(`preserves fixed rotated ODS heights (${angle})`, async () => {
    const nextY = async (height: number) => {
      const pdf = PdfDocument.load(await convert(workbook(angle, height, false)));
      return pdf.getPage(0).evaluateDisplayList().glyphs[30]!.baselineY;
    };
    assert.ok(Math.abs(await nextY(12.64) - await nextY(60) - 47.36) < 0.01);
  });
}

for (const angle of [90, -90]) {
  it(`fits wrapped rotated labels without using the horizontal column width (${angle})`, async () => {
    const output = await convert(workbook(angle, 12.64, true, true));
    assert.deepEqual(output, await convert(workbook(angle, 60, true, true)));
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const ys = glyphs.slice(24, -24).flatMap(g => g.outline?.segments.flatMap(s => "y" in s ? [s.y] : []) ?? []);
    assert.ok(Math.max(...ys) < glyphs[18]!.baselineY);
    assert.ok(Math.min(...ys) > glyphs.at(-24)!.bbox[3]);
  });
  it(`preserves merged rotated geometry (${angle})`, async () => {
    assert.deepEqual(await convert(workbook(angle, 12.64, true, false, true)),
      await convert(workbook(angle, 12.64, false, false, true)));
  });
}

it("keeps automatic height metadata and rotation in XLSX and all values in CSV", async () => {
  const files = new Map([["/input.ods", workbook(90, 60, true)]]);
  for (const format of ["xlsx", "csv"]) {
    const result = await runSofficeCli(["--convert-to", format, "/input.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const entries = readZipArchiveEntries(files.get("/input.xlsx")!);
  const xml = (name: string) => parseXml(new TextDecoder().decode(entries.get(name)!));
  const row = xml("xl/worksheets/sheet1.xml").children.find(n => n.localName === "sheetData")!.children[4]!;
  assert.equal(row.attributes.find(a => a.localName === "customHeight"), undefined);
  const styles = xml("xl/styles.xml").children.find(n => n.localName === "cellXfs")!.children;
  assert.ok(styles.some(s => s.children.some(n => n.localName === "alignment" && n.attributes.some(a => a.localName === "textRotation" && a.value === "90"))));
  assert.deepEqual(new TextDecoder().decode(files.get("/input.csv")).trim().split("\n").map(s => s.trim().split('"').join("")),
    Array.from({ length: 9 }, (_, i) => `Test ${i + 1}`));
});
