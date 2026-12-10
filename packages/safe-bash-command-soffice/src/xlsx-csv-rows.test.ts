import assert from "node:assert/strict";
import { it } from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

for (const route of ["sdk", "command"]) for (const dimension of ["A1:C21", "A1:C1001"]) for (const tail of ["", "text", "formula"]) {
  it(`${route} exports occupied XLSX rows with dimension ${dimension} and ${tail || "formatting-only"} tail`, async () => {
    const content = '<row r="1"><c r="A1" t="inlineStr"><is><t>value</t></is></c></row>' +
      Array.from({ length: 20 }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}"><v>${i}</v></c><c r="C${i + 2}"><f>A${i + 2}+1</f><v>${i + 1}</v></c></row>`).join("");
    const trailing = Array.from({ length: 980 }, (_, i) => `<row r="${i + 22}"><c r="A${i + 22}" s="6">${i === 3 && tail ? tail === "text" ? '<v>25</v>' : '<f>""</f><v/>' : ""}</c></row>`).join("");
    const bytes = createStoredZipArchive({ "xl/worksheets/sheet1.xml": new TextEncoder().encode(
      `<worksheet><dimension ref="${dimension}"/><sheetData>${content}${trailing}</sheetData></worksheet>`
    ) });
    const files = new Map([["/input.xlsx", bytes]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", bytes);
    const args = ["--headless", "--convert-to", "csv", "/input.xlsx"];
    const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.equal(result.exitCode, 0);
    const output = route === "sdk" ? files.get("/input.csv") : await readFuseFile(fs, "/input.csv");
    const expected = "value,,\n" + Array.from({ length: 20 }, (_, i) => `${i},,${i + 1}\n`).join("") +
      (tail ? ",,\n,,\n,,\n" + (tail === "text" ? "25,,\n" : ",,\n") : "");
    assert.equal(new TextDecoder().decode(output), expected);
  });
}
