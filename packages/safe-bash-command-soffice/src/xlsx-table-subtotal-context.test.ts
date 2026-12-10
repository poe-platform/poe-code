import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function workbook(variant: string): Uint8Array {
  const hidden = variant.startsWith("hidden") || variant === "cached-hidden";
  const formula = `SUBTOTAL(${variant === "hidden9" ? 9 : 109},${variant.endsWith("range") ? "D2:D10" : "Table1[Age]"})`;
  const entries = {
    ...xlsxMetadata("People"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}" xmlns:r="${rel}"><sheetData>
      <row r="1"><c r="D1" t="inlineStr"><is><t>Age</t></is></c></row>
      ${[40, 45, 42, 43, 44, 41, 39, 46, 42].map((value, index) => `<row r="${index + 2}"${hidden && index === 1 ? ' hidden="1"' : ''}><c r="D${index + 2}"><v>${value}</v></c></row>`).join("")}
      <row r="11"><c r="A11"><f>1+1</f></c><c r="D11"><f>${formula}</f>${variant.startsWith("cached") ? '<v>382</v>' : ''}</c></row>
      </sheetData><tableParts count="1"><tablePart r:id="table"/></tableParts></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="table" Type="${rel}/table" Target="../tables/people.xml"/></Relationships>`,
    "xl/tables/people.xml": `<table xmlns="${ns}" id="1" name="Table1" displayName="Table1" ref="A1:D11" totalsRowCount="1"><tableColumns count="4"><tableColumn id="1" name="Name"/><tableColumn id="2" name="City"/><tableColumn id="3" name="Country"/><tableColumn id="4" name="Age" totalsRowFunction="sum"/></tableColumns></table>`
  };
  return createStoredZipArchive(Object.fromEntries(Object.entries(entries).filter(([path]) => variant !== "missing-table" || path !== "xl/tables/people.xml").map(([path, xml]) => [path, encode(xml)])));
}

for (const variant of ["cached", "cached-hidden", "uncached", "hidden109", "hidden9", "range", "hidden-range", "missing-table"]) {
  for (const format of ["html", "csv", "pdf"]) it(`exports table SUBTOTAL: ${variant}, ${format}, command and SDK`, async () => {
    const input = workbook(variant), before = input.slice(), existing = encode("existing destination");
    const expected = variant === "hidden109" || variant === "hidden-range" ? 337 : 382;
    let reference: Uint8Array | undefined;
    for (const route of ["async", "sync", "command"]) {
      const destination = `/out/input.${format}`, files = new Map([["/input.xlsx", input], [destination, existing]]);
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/out"); await writeFuseFile(fs, "/input.xlsx", input); await writeFuseFile(fs, destination, existing);
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode(bytes); } }
      });
      const output = route === "command" ? await readFuseFile(fs, destination) : files.get(destination)!;
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), before);
      if (variant === "missing-table" || route === "sync" && format === "pdf") {
        assert.equal(result.exitCode, 1, `${route}: missing table or unavailable sync PDF must fail`);
        assert.deepEqual(output, existing);
        continue;
      }
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      if (reference) assert.deepEqual(output, reference, `${route}: command and SDK bytes agree`);
      reference = output;
      const text = format === "pdf" ? PdfDocument.load(output).extractText() : decode(output);
      assert.ok(text.includes(String(expected)), `${route}: expected ${expected}: ${text}`);
      assert.ok(!text.includes("#REF!"), text);
      if (format === "html") assert.equal(text.split("<tr>").length - 1, variant.startsWith("hidden") || variant === "cached-hidden" ? 10 : 11);
    }
  });
}
