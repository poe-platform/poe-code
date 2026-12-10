import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Real LibreOffice BIFF8 fixture; provenance and hash are documented with its importer test.
const workbook = readFileSync(new URL("../../spreadsheet-format-xls/src/fixtures/formula-reference.xls", import.meta.url));
const decoder = new TextDecoder();
for (const route of ["map", "command"]) for (const format of ["xlsx", "pdf", "csv"]) {
  test(`XLS empty print records preserve content in ${format} (${route})`, async () => {
    const files = new Map<string, Uint8Array>([["/input.xls", workbook]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", workbook);
    const target = format === "csv" ? "csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,-1" : format;
    const args = ["--headless", "--convert-to", target, "--outdir", "/out", "/input.xls"];
    let stderr = "";
    const result = route === "map" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const read = async (path: string) => route === "map" ? files.get(path)! : readFuseFile(fs, path);
    assert.deepEqual(new Uint8Array(await read("/input.xls")), new Uint8Array(workbook));
    if (format === "csv") {
      const original = XLSX.read(workbook);
      for (const name of ["One", "Two"]) {
        const restored = XLSX.read(await read(`/out/input-${name}.csv`), { type: "array" });
        assert.deepEqual(XLSX.utils.sheet_to_json(restored.Sheets[restored.SheetNames[0]!]!, { header: 1, defval: "" }),
          XLSX.utils.sheet_to_json(original.Sheets[name]!, { header: 1, defval: "" }));
      }
    } else if (format === "xlsx") {
      const bytes = await read("/out/input.xlsx"), entries = readZipArchiveEntries(bytes);
      for (const index of [1, 2]) {
        const sheet = parseXml(decoder.decode(entries.get(`xl/worksheets/sheet${index}.xml`)));
        const headerFooter = sheet.children.find(node => node.localName === "headerFooter");
        assert.ok(headerFooter?.children.every(node => node.text === ""));
        const margins = sheet.children.find(node => node.localName === "pageMargins")!;
        const attributes = Object.fromEntries(margins.attributes.map(a => [a.name, Number(a.value)]));
        assert.ok(Math.abs(attributes.left! - 19 / 25.4) < 0.001);
        assert.ok(Math.abs(attributes.top! - 25 / 25.4) < 0.001);
        assert.equal(attributes.header, 0.5);
        const setup = sheet.children.find(node => node.localName === "pageSetup")!;
        const settings = Object.fromEntries(setup.attributes.map(a => [a.name, a.value]));
        assert.equal(settings.orientation, index === 1 ? "portrait" : undefined);
        assert.equal(settings.paperSize, index === 1 ? "1" : undefined);
        if (index === 2) for (const field of ["scale", "firstPageNumber", "copies"]) assert.equal(settings[field], undefined);
      }
      const original = XLSX.read(workbook), restored = XLSX.read(bytes);
      assert.deepEqual(restored.SheetNames, original.SheetNames);
      for (const name of original.SheetNames) for (const [address, cell] of Object.entries(original.Sheets[name]!)) {
        if (address.startsWith("!")) continue;
        assert.equal(restored.Sheets[name]![address]?.v, cell.v, `${name}!${address}`);
        // XLSX serialization quotes sheet names even when the quotes are optional.
        assert.equal(restored.Sheets[name]![address]?.f?.replaceAll("'Two'!", "Two!"), cell.f, `${name}!${address}`);
      }
    } else {
      const pdf = PdfDocument.load(await read("/out/input.pdf"));
      assert.equal(pdf.pageCount, 2);
      for (const index of [0, 1]) {
        const page = pdf.getPage(index), text = page.extractText();
        assert.ok(page.height > page.width);
        assert.ok(!text.includes("Page "), text);
        assert.ok(!text.split("\n").some(line => ["One", "Two"].includes(line.trim())), text);
        assert.ok(text.includes(index === 0 ? "Single references" : "Data referenced"), text);
      }
      assert.equal(pdf.getPage(0).width, 612);
      assert.equal(pdf.getPage(0).height, 792);
    }
  });
}
