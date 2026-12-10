import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function workbook(variant: string): Uint8Array {
  const hidden = variant.startsWith("hidden");
  const formula = `SUBTOTAL(${variant === "hidden9" ? 9 : 109},${variant === "range" ? "D2:D10" : "Table1[Age]"})`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Data"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}" xmlns:r="${rel}"><sheetData><row r="1"><c r="D1" t="inlineStr"><is><t>Age</t></is></c></row>${[40, 45, 40, 40, 40, 40, 40, 40, 57].map((value, index) => `<row r="${index + 2}"${hidden && index === 1 ? ' hidden="1"' : ""}><c r="D${index + 2}"><v>${value}</v></c></row>`).join("")}<row r="11"><c r="D11"><f>${formula}</f>${variant === "cached" ? "<v>382</v>" : ""}</c></row></sheetData><tableParts><tablePart r:id="table"/></tableParts></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="table" Type="${rel}/table" Target="../tables/table1.xml"/></Relationships>`,
    "xl/tables/table1.xml": `<table xmlns="${ns}" name="Table1" displayName="Table1" ref="D1:D11" totalsRowCount="1"><tableColumns count="1"><tableColumn id="1" name="Age"/></tableColumns></table>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}

for (const variant of ["cached", "uncached", "hidden109", "hidden9", "range"]) for (const format of ["html", "csv", "pdf"]) {
  it(`calculates table SUBTOTAL: ${variant}, ${format}, command and SDK`, async () => {
    const input = workbook(variant), expected = variant === "hidden109" ? "337" : "382";
    const args = ["--headless", "--convert-to", format, "/input.xlsx"];
    let reference: Uint8Array | undefined;
    for (const route of format === "pdf" ? ["async", "command"] : ["async", "sync", "command"]) {
      const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "command" ? await readFuseFile(fs, `/input.${format}`) : files.get(`/input.${format}`)!;
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), input);
      if (reference) assert.deepEqual(output, reference);
      reference = output;
      const text = format === "pdf" ? PdfDocument.load(output).extractText() : new TextDecoder().decode(output);
      assert.ok(text.includes(expected), text);
      assert.ok(!text.includes("#REF!"), text);
    }
  });
}

it("preserves input and existing HTML when a required table definition is missing", async () => {
  const { readZipArchiveEntries } = await import("./index.js");
  const entries = readZipArchiveEntries(workbook("uncached"));
  entries.delete("xl/tables/table1.xml");
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const previous = new TextEncoder().encode("existing HTML");
  const args = ["--convert-to", "html", "/input.xlsx"];
  for (const route of ["async", "sync", "command"]) {
    const files = new Map([["/input.xlsx", input], ["/input.html", previous]]), fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.equal(result.exitCode, 1);
    for (const [path, expected] of [["/input.xlsx", input], ["/input.html", previous]] as const)
      assert.deepEqual(route === "command" ? await readFuseFile(fs, path) : files.get(path), expected);
  }
});
