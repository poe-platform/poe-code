import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

async function convert(input: Uint8Array, route: string) {
  const args = ["--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
  if (route === "buffered") {
    const files = new Map([["/input.xlsx", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get("/input.xlsx"), input);
    return files.get("/out/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
  return readFuseFile(fs, "/out/input.pdf");
}

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xlsx/formats.xlsx at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573. Original SHA256:
// 7bc3a117aa8f74fa1093376581fec69a0128415f60474455ae27c5ad2440f3f3.
// Only shared string 3's second run has rFont/sz/charset/family removed;
// its underline and text remain, isolating unsupported rich-text font overrides.
it("exports the native five-page fraction workbook identically through both APIs", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/fraction-literal-formats.xlsx", import.meta.url)));
  const buffered = await convert(input, "buffered");
  assert.deepEqual(await convert(input, "command"), buffered);
  const pdf = PdfDocument.load(buffered);
  assert.equal(pdf.pageCount, 5);
  const text = pdf.getPage(3).extractText();
  assert.ok(text.includes("1 1/5"), text);
  assert.ok(text.includes("1  1/5"), text);
});

for (const separator of ['" "', '"  "', '\\ ']) {
  it(`preserves ${separator} in styled XLSX fractions through both APIs`, async () => {
    const spaces = separator === '"  "' ? "  " : " ";
    const sheet = XLSX.utils.aoa_to_sheet([[1.2], [-1.2], [.2], [2], [0]]);
    sheet["!cols"] = [{ wch: 30 }];
    for (let row = 1; row <= 5; row++) sheet[`A${row}`]!.z = `"pre"#${separator}?/?"post"`;
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Fractions");
    const input = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
    const buffered = await convert(input, "buffered");
    assert.deepEqual(await convert(input, "command"), buffered);
    const text = PdfDocument.load(buffered).extractText();
    assert.ok(text.includes(`pre1${spaces}1/5post`), text);
    assert.ok(text.includes(`-pre1${spaces}1/5post`), text);
    assert.ok(text.includes("pre1/5post"), text);
    assert.ok(text.includes(`pre2${spaces}   post`), text);
    assert.ok(text.includes(`pre0${spaces}   post`), text);
  });
}
