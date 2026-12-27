import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, createQuotaFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory, mkdirFusePath } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const encode = new TextEncoder(), decode = new TextDecoder();
const metadata = xlsxMetadata("Summary");
const input = createStoredZipArchive(Object.fromEntries(Object.entries({ ...metadata,
  "xl/workbook.xml": metadata["xl/workbook.xml"].replace("<sheets>", '<workbookPr date1904="1"/><sheets>')
    .replace("</sheets>", '<sheet name="Data" sheetId="2" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="data"/></sheets><calcPr calcMode="manual"/>'),
  "xl/_rels/workbook.xml.rels": metadata["xl/_rels/workbook.xml.rels"].replace("</Relationships>", '<Relationship Id="data" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>'),
  "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1"><c r="A1"><f>Data!A1+B1</f></c><c r="B1"><f>1+2</f><v>77</v></c><c r="C1" t="b"><f>1=1</f><v>0</v></c><c r="D1" t="str"><f>"cached"</f><v/></c><c r="E1" t="e"><f>1</f><v>#N/A</v></c></row>
    <row r="2"><c r="A2"><f>IF(C1,100,B1+1)</f><v/></c><c r="B2"><f>D1&amp;"suffix"</f></c><c r="C2"><f>E1</f></c><c r="D2"><f>A1+A2</f><v></v></c><c r="E2"><f>1/0</f></c></row>
  </sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>7*6</f></c></row></sheetData></worksheet>'
}).map(([path, xml]) => [path, encode.encode(xml)])));
const args = ["--convert-to", "xlsx", "--outdir", "/out", "/input.xlsx"];

for (const route of ["buffered", "command"]) it(`completes missing XLSX caches using preserved typed and cross-sheet dependencies (${route})`, async () => {
  const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.xlsx", input);
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "buffered" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
    const parts = readZipArchiveEntries(output);
    for (const [path, expected] of [
      ["xl/worksheets/sheet1.xml", [
        ["A1", "'Data'!A1+B1", "119"], ["B1", "1+2", "77"], ["C1", "1=1", "0"], ["D1", '"cached"', ""], ["E1", "1", "#N/A"],
        ["A2", "IF(C1,100,B1+1)", "78"], ["B2", 'D1&"suffix"', "suffix"], ["C2", "E1", "#N/A"], ["D2", "A1+A2", "197"], ["E2", "1/0", "#DIV/0!"]
      ]], ["xl/worksheets/sheet2.xml", [["A1", "7*6", "42"]]]
    ] as const) {
      const sheet = parseXml(decode.decode(parts.get(path)!));
      const cells = sheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
      for (const [address, formula, value] of expected) {
        const cell = cells.find(node => node.attributes.some(attr => attr.localName === "r" && attr.value === address))!;
        assert.equal(cell.children.find(node => node.localName === "f")?.text, formula, address);
        assert.equal(cell.children.find(node => node.localName === "v")?.text, value, address);
      }
    }
    assert.ok(decode.decode(parts.get("xl/workbook.xml")!).includes('date1904="1"'));
    assert.deepEqual(route === "buffered" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
  } finally { await fs.destroy(); }
});

for (const failure of ["input", "output", "quota", "abort"]) it(`preserves XLSX input and existing output when cache completion hits ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = failure === "quota" ? createQuotaFuseFileSystem(backing, { maxBytes: input.length + 64, maxOpenFiles: 8 }) : backing;
  try {
    await writeFuseFile(fs, "/input.xlsx", input);
    await mkdirFusePath(fs, "/out");
    await writeFuseFile(fs, "/out/input.xlsx", encode.encode("previous"));
    const controller = new AbortController(), reason = new Error("cancel cache completion");
    if (failure === "abort") controller.abort(reason);
    const operation = runSofficeFileCli(args, { filesystem: fs, signal: controller.signal,
      limits: failure === "input" ? { maxInputBytes: input.length - 1 } : failure === "output" ? { maxOutputBytes: 1 } : {},
      stdout: { async write() {} }, stderr: { async write() {} }
    });
    if (failure === "abort") await assert.rejects(operation, error => error === reason);
    else if (failure === "quota") await assert.rejects(operation, { code: "ENOSPC" });
    else await assert.rejects(operation, { name: "RangeError", message: `${failure === "input" ? "Input" : "Output"} byte limit exceeded` });
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
    assert.equal(decode.decode(await readFuseFile(fs, "/out/input.xlsx")), "previous");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode.decode(entry.name)).sort(), ["input.xlsx", "out"]);
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => decode.decode(entry.name)), ["input.xlsx"]);
  } finally { await fs.destroy(); if (fs !== backing) await backing.destroy(); }
});
