import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

async function convert(input: Uint8Array, route: string, format = "pdf") {
  const args = ["--convert-to", format, "--outdir", "/out", "/input.ods"];
  if (route === "buffered") {
    const files = new Map([["/input.ods", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get("/input.ods"), input);
    return files.get(`/out/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
  return readFuseFile(fs, `/out/input.${format}`);
}

// LibreOffice core (MPL-2.0), sc/qa/unit/data/ods/
// tdf88782_AutofillLinearNumbersInMergedCells.ods at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; original SHA256:
// 493bd9eb57c18bc7ce75a31546e0155c12a8a89524755319ebdfe757eabee2d9.
// The variant clones ro1 as qaBreak, adds fo:break-before="page", and assigns
// that style to row 46. All other ZIP entries and worksheet content are unchanged.
it("preserves ODS manual row breaks in PDF and XLSX through command and SDK", async () => {
  const original = new Uint8Array(await readFile(new URL("./fixtures/merged-autofill.ods", import.meta.url)));
  const input = new Uint8Array(await readFile(new URL("./fixtures/merged-autofill-manual-break.ods", import.meta.url)));
  const control = PdfDocument.load(await convert(original, "buffered"));
  const bytes = await convert(input, "buffered");
  assert.deepEqual(await convert(input, "command"), bytes);
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 5);
  const heading = "LibreOffice Result:";
  assert.ok(control.getPage(0).extractText().includes(heading));
  assert.ok(!pdf.getPage(0).extractText().includes(heading));
  assert.ok(pdf.getPage(1).extractText().includes(heading));
  const xlsx = await convert(input, "buffered", "xlsx");
  assert.deepEqual(readZipArchiveEntries(await convert(input, "command", "xlsx")), readZipArchiveEntries(xlsx));
  const entries = readZipArchiveEntries(xlsx);
  const sheet = parseXml(new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")!));
  assert.equal(sheet.children.find(node => node.localName === "pageSetup")?.attributes.find(a => a.name === "paperSize")?.value, "9");
  const breaks = sheet.children.find(node => node.localName === "rowBreaks")!;
  assert.deepEqual(Object.fromEntries(breaks.attributes.map(a => [a.name, a.value])), { count: "1" });
  assert.deepEqual(breaks.children.map(node => Object.fromEntries(node.attributes.map(a => [a.name, a.value]))),
    [{ id: "45", max: "16383", man: "1" }]);
  const controlEntries = readZipArchiveEntries(await convert(original, "buffered", "xlsx"));
  const controlSheet = parseXml(new TextDecoder().decode(controlEntries.get("xl/worksheets/sheet1.xml")!));
  assert.equal(controlSheet.children.find(node => node.localName === "pageSetup")?.attributes.find(a => a.name === "paperSize")?.value, "9");
  assert.deepEqual(sheet.children.filter(node => node.localName !== "rowBreaks"), controlSheet.children,
    "cell values, formulas, merges and other worksheet metadata are unchanged");
  assert.deepEqual(await convert(input, "buffered", "csv"), await convert(original, "buffered", "csv"));
});
