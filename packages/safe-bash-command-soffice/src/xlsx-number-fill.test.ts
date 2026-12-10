import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

async function convert(input: Uint8Array) {
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "command"]) {
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "bytes" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    if (reference) assert.deepEqual(output, reference);
    reference = output;
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), new Uint8Array(input));
  }
  return PdfDocument.load(reference!);
}


function workbook(width: number, format: string, value = -987654321) {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const escaped = format.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><numFmts count="1"><numFmt numFmtId="164" formatCode="${escaped}"/></numFmts><fonts count="1"><font><sz val="10"/><name val="Arial"/></font></fonts><cellXfs count="1"><xf numFmtId="164" fontId="0"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><cols><col min="1" max="1" width="${width}" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" s="0"><f>${value}</f></c></row></sheetData></worksheet>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

it("anchors accounting signs as columns widen through command and SDK", async () => {
  const positions = [];
  for (const width of [14.85546875, 30]) {
    const pdf = await convert(workbook(width, '#,##0;\\-* #,##0'));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), "-987,654,321");
    positions.push({sign: glyphs.find(g => g.unicode === "-")!.matrix[4], digits: glyphs.find(g => g.unicode === "9")!.matrix[4]});
  }
  assert.ok(Math.abs(positions[0]!.sign - positions[1]!.sign) < 3, JSON.stringify(positions));
  assert.ok(positions[1]!.digits - positions[0]!.digits > 70, JSON.stringify(positions));
});

for (const [value, format, literal] of [
  [-987654321, '#,##0;\\-*.#,##0', false],
  [987654321, '*. #,##0;0', false],
  [0, '0;0;"zero"*.', false],
  [-987654321, '#,##0;\\-"."#,##0', true],
  [-987654321, '#,##0;\\-\\*#,##0', true],
  [-987654321, '#,##0;\\-"*"#,##0', true]
] as const) it(`preserves fill versus literal glyphs: ${format}`, async () => {
  const pdf = await convert(workbook(30, format, value));
  const text = pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
  const count = Array.from(text).filter(c => c === "." || c === "*").length;
  assert.ok(literal ? count === 1 : count > 10, text);
  assert.ok(text.includes(value === 0 ? "zero" : "987,654,321"), text);
});

it("prints a zero section consisting only of fill", async () => {
  const pdf = await convert(workbook(30, '0;0;*.', 0));
  const text = pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
  assert.ok(text.length > 10 && Array.from(text).every(c => c === "."), text);
});
