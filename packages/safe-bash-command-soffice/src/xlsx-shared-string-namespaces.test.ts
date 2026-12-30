import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const original = new Uint8Array(readFileSync(new URL("./fixtures/csv-separator-marker/marker.xlsx", import.meta.url)));

for (const prefix of ["", "ns0", "spreadsheetPrefixLongerThanSixteen"]) {
  const entries = readZipArchiveEntries(original);
  if (prefix) {
    const xml = new TextDecoder().decode(entries.get("xl/sharedStrings.xml"))
      .replace(/<(\/?)(sst|si|r|t)(?=[\s/>])/g, `<$1${prefix}:$2`)
      .replace("xmlns=", `xmlns:${prefix}=`);
    entries.set("xl/sharedStrings.xml", encode(xml));
  }
  const bytes = createStoredZipArchive(Object.fromEntries(entries));
  for (const route of ["command", "async", "sync"]) {
    it(`preserves shared strings with ${prefix || "default namespace"} through ${route}`, async () => {
      const args = ["--headless", "--convert-to", "csv", "/marker.xlsx"];
      const files = new Map<string, Uint8Array>([["/marker.xlsx", bytes.slice()]]);
      if (route === "command") {
        const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
        let stderr = "";
        try {
          await writeFuseFile(fs, "/marker.xlsx", bytes);
          const result = await createSofficeCommand().execute({ command: "soffice", args, fs, cwd: "/", env: {},
            stdin: { async *[Symbol.asyncIterator]() {} }, signal: AbortSignal.timeout(20_000),
            stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
            registerCleanup(cleanup) { cleanups.push(cleanup); }
          });
          assert.equal(result.exitCode, 0, stderr);
          files.set("/marker.xlsx", await readFuseFile(fs, "/marker.xlsx"));
          files.set("/marker.csv", await readFuseFile(fs, "/marker.csv"));
        } finally {
          for (const cleanup of cleanups.reverse()) await cleanup();
          await fs.destroy();
        }
      } else {
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
      }
      assert.deepEqual(files.get("/marker.xlsx"), bytes);
      // Native LibreOffice produces the same bytes for each namespace spelling.
      assert.equal(new TextDecoder().decode(files.get("/marker.csv")), '"sep=,"\nName,Count\nAlpha,12\n');
    });
  }
}

for (const namespace of ["", "http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"]) {
  for (const run of [runSofficeCli, runSofficeCliSync]) {
    it(`preserves rich strings, empty indices and namespace scopes (${run.name}, ${namespace || "legacy"})`, async () => {
      const bytes = createStoredZipArchive({
        "xl/sharedStrings.xml": encode(`<sst xmlns="${namespace}" xmlns:foreign="urn:foreign">
          <si/><foreign:si><foreign:t>ignored index</foreign:t></foreign:si>
          <si><r><t xml:space="preserve"> A&amp; </t></r><r><t>_x0042_</t></r><foreign:t>ignored text</foreign:t></si>
          <si><t xmlns="urn:foreign">ignored text</t><t>tail_x000D_\nend</t></si>
        </sst>`),
        "xl/worksheets/sheet1.xml": encode('<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c><c t="s"><v>2</v></c></row></sheetData></worksheet>')
      });
      const files = new Map([["/strings.xlsx", bytes]]);
      const result = await run(["--convert-to", "csv", "/strings.xlsx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(new TextDecoder().decode(files.get("/strings.csv")), ', A& B,"tail\nend"\n');
    });
  }
}
