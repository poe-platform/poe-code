import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// LibreOffice (MPL-2.0), sc/qa/unit/data/xlsx/tdf151818_SmartartThemeFontColor.xlsx
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; SHA256
// 379aece9fa1610bed5c9a84af406b5c3808249a9139addc3d0b36e5608c2ff77.
const original = new Uint8Array(readFileSync(new URL("./fixtures/smartart.xlsx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();
for (const route of ["command", "file", "async", "sync"]) for (const variant of ["original", "cell-drawing", "cell-only"]) {
  for (const format of ["pdf", "csv", "html", "xlsx", 'pdf:calc_pdf_Export:{"PageRange":{"type":"string","value":"1"}}', 'pdf:calc_pdf_Export:{"PageRange":{"type":"string","value":"2"}}', 'pdf:calc_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"17"}}']) for (const existing of [false, true]) {
    test(`SmartArt ${route} ${variant} ${format} existing=${existing}`, async () => {
      const entries = readZipArchiveEntries(original), sheetPath = "xl/worksheets/sheet1.xml";
      let sheet = decoder.decode(entries.get(sheetPath));
      if (variant !== "original") sheet = sheet.replace("<sheetData/>", '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>CELL CONTROL</t></is></c></row></sheetData>');
      if (variant === "cell-only") sheet = sheet.replace('<drawing r:id="rId1"/>', "");
      entries.set(sheetPath, encoder.encode(sheet));
      const input = variant === "original" ? original.slice() : createStoredZipArchive(Object.fromEntries(entries));
      const before = input.slice(), extension = format.split(":")[0]!, path = `/out/input.${extension}`;
      const previous = encoder.encode("QA destination sentinel"), files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      await mkdirFusePath(fs, "/out");
      if (existing) { files.set(path, previous); await writeFuseFile(fs, path, previous); }
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
      let stderr = "", stdout = "";
      const streams = { stdout: { async write(bytes: Uint8Array) { stdout += decoder.decode(bytes); } }, stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } } };
      const result = route === "command" ? await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams })
        : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, ...streams })
        : await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      const error = "stderr" in result ? result.stderr : stderr, memory = route === "async" || route === "sync";
      const succeeds = extension === "csv" || variant === "cell-only"
        && !(route === "sync" && ["pdf", "xlsx"].includes(extension))
        && !(extension === "pdf" && format.includes('"value":"2"'));
      assert.equal(result.exitCode, succeeds ? 0 : 1, error);
      if (succeeds) {
        const output = memory ? files.get(path) : await readFuseFile(fs, path);
        assert.ok(output?.length);
        assert.notDeepEqual(output, previous);
        if (extension === "csv") assert.equal(decoder.decode(output), variant === "original" ? "\n" : "CELL CONTROL\n");
        if (extension === "pdf") assert.ok(decoder.decode(output).startsWith("%PDF-"));
      } else {
        if (extension === "pdf" && route !== "sync" && variant !== "cell-only") assert.ok(error.includes("Unsupported XLSX SmartArt diagram"), error);
        assert.equal("stdout" in result ? result.stdout : stdout, "");
        if (memory) assert.deepEqual(files.get(path), existing ? previous : undefined);
        else if (existing) assert.deepEqual(await readFuseFile(fs, path), previous);
        else await assert.rejects(readFuseFile(fs, path));
      }
      assert.deepEqual(memory ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), before);
      if (memory) assert.deepEqual([...files.keys()].sort(), (existing || succeeds ? ["/input.xlsx", path] : ["/input.xlsx"]).sort());
      else {
        assert.deepEqual((await readFuseDirectory(fs, "/out")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type })), existing || succeeds ? [{ name: `input.${extension}`, type: "file" }] : []);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.xlsx", "out"]);
      }
    });
  }
}
