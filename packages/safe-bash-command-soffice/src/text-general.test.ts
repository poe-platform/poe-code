import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const decode = new TextDecoder(), encode = new TextEncoder();
it("keeps Calc TEXT General fractions decimal across exponent and precision boundaries", async () => {
  const cases: [number, string][] = [
    [0, "0"], [1e-4, "0.0001"], [1e-5, "0.00001"], [1e-8, "0.00000001"],
    [1e-9, "0.000000001"], [1e-10, "0.0000000001"], [1e-14, "0.00000000000001"], [1e-15, "0.000000000000001"],
    [1e-16, "0.0000000000000001"], [1e-30, "0." + "0".repeat(29) + "1"],
    [1e-300, "0." + "0".repeat(299) + "1"], [1e-301, "0"], [5e-301, "0." + "0".repeat(299) + "1"],
    [1.234567890123456e-10, "0.000000000123456789012346"],
    [1.2345678e-9, "0.0000000012345678"], [1.234567891e-9, "0.000000001234567891"],
    [9.999999999e-10, "0.0000000009999999999"]
  ];
  const signed = cases.flatMap(([value, text]) => [[value, text], [-value, text === "0" ? text : `-${text}`]] as const);
  const rows = signed.map(([value], index) => `<row r="${index + 1}"><c r="A${index + 1}" t="str"><f>TEXT(${value},"General")</f></c></row>`).join("");
  const source = createStoredZipArchive({ "xl/worksheets/sheet1.xml": encode.encode(`<worksheet><sheetData>${rows}</sheetData></worksheet>`) });
  const files = new Map([["/input.xlsx", source]]);
  const result = await runSofficeCli(["--convert-to", "csv", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(decode.decode(files.get("/input.csv")!), signed.map(([, text]) => text).join("\n") + "\n");
});

for (const [value, decimal] of [[1e-9, "0.000000001"], [1.234567891e-9, "0.000000001234567891"],
  [9.999999999e-10, "0.0000000009999999999"], [1e-10, "0.0000000001"]] as const)
for (const cached of [false, true]) for (const pattern of ["General", "0.000000000"]) {
  if (value !== 1e-9 && pattern !== "General") continue;
  const expected = pattern === "General" ? decimal : value.toFixed(9);
  it(`exports ${value} shared TEXT decimal strings with ${pattern} (cached=${cached})`, async () => {
    const cells = `<row r="1"><c r="A1" t="str"><f t="shared" ref="A1:A3" si="0">TEXT(C1,B1)</f><v>master cache</v></c><c r="B1" t="inlineStr"><is><t>General</t></is></c><c r="C1" t="inlineStr"><is><t>master cache</t></is></c></row>` +
      [2, 3].map(row => `<row r="${row}"><c r="A${row}" t="str"><f t="shared" si="0"/>${cached ? `<v>${row === 2 ? "" : "-"}${expected}</v>` : ""}</c><c r="B${row}" t="inlineStr"><is><t>${pattern}</t></is></c><c r="C${row}"><v>${row === 2 ? "" : "-"}${value}</v></c></row>`).join("");
    const metadata = xlsxMetadata("Tests");
    const input = createStoredZipArchive(Object.fromEntries(Object.entries({ ...metadata,
      "xl/workbook.xml": metadata["xl/workbook.xml"].replace("<sheets>", '<workbookPr date1904="1"/><sheets>'),
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="3" width="24" customWidth="1"/></cols><sheetData>${cells}</sheetData></worksheet>`
    }).map(([name, xml]) => [name, encode.encode(xml)])));
    for (const target of ["csv", "selected", "html", "pdf", "xlsx"]) {
      const extension = target === "selected" ? "csv" : target;
      const format = target === "selected" ? "csv:Text - txt - csv (StarCalc):44,34,76,1,,,false,,false,false,,1" : extension;
      const path = `/out/input${target === "selected" ? "-Tests" : ""}.${extension}`;
      let reference: Uint8Array | undefined;
      for (const route of ["async", "command"]) {
        const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
        const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.xlsx", input);
        let stderr = "";
        const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const output = route === "async" ? files.get(path)! : await readFuseFile(fs, path);
        assert.deepEqual(route === "async" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
        if (reference) assert.deepEqual(extension === "xlsx" ? readZipArchiveEntries(output) : output,
          extension === "xlsx" ? readZipArchiveEntries(reference) : reference);
        reference = output;
        let text: string;
        if (extension === "xlsx") {
          const parts = readZipArchiveEntries(output);
          assert.ok(decode.decode(parts.get("xl/workbook.xml")!).includes('date1904="1"'));
          text = decode.decode(parts.get("xl/worksheets/sheet1.xml")!);
          for (const row of [1, 2, 3]) assert.ok(text.includes(`TEXT(C${row},B${row})`), text);
        } else text = extension === "pdf" ? PdfDocument.load(output).extractText() : decode.decode(output);
        assert.ok(text.includes("master cache"), text);
        assert.ok(text.includes(expected), text);
        assert.ok(text.includes(`-${expected}`), text);

      }
    }
  });
}
