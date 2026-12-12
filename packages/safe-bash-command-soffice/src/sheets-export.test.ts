import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
for (const cached of [false, true]) for (const mode of ["command", "async"]) {
  test(`exports SHEETS with the XLSX namespace (${mode}, cached=${cached})`, async () => {
    const input = createStoredZipArchive({
      mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
      "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"><office:automatic-styles><style:style style:name="hidden" style:family="table"><style:table-properties table:display="false"/></style:style></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row table:number-rows-repeated="4"/><table:table-row><table:table-cell table:number-columns-repeated="6"/><table:table-cell table:formula="of:=SHEETS()" office:value-type="float"${cached ? ' office:value="2"' : ""}><text:p>${cached ? "2" : ""}</text:p></table:table-cell></table:table-row></table:table><table:table table:name="Hidden" table:style-name="hidden"><table:table-row><table:table-cell/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`)
    });
    const files = new Map<string, Uint8Array>([["/input.ods", input]]);
    const args = ["--headless", "--convert-to", "xlsx", "/input.ods"];
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
      files.set("/input.xlsx", await readFuseFile(fs, "/input.xlsx"));
    } else {
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(files.get("/input.ods"), input);
    }
    for (const roundtrip of [false, true]) {
      if (roundtrip) {
        const result = await runSofficeCli(["--convert-to", "xlsx", "--outdir", "/reexport", "/input.xlsx"], files);
        assert.equal(result.exitCode, 0, result.stderr);
      }
      const entries = readZipArchiveEntries(files.get(roundtrip ? "/reexport/input.xlsx" : "/input.xlsx")!);
      const sheet = parseXml(decode(entries.get("xl/worksheets/sheet1.xml")!));
      const cell = sheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children)
        .find(node => node.attributes.some(attribute => attribute.localName === "r" && attribute.value === "G5"))!;
      assert.equal(cell.children.find(node => node.localName === "f")?.text, "_xlfn.SHEETS()");
      assert.equal(cell.children.find(node => node.localName === "v")?.text, "2");
    }
    const reopened = await runSofficeCli(["--convert-to", "csv", "/input.xlsx"], files);
    assert.equal(reopened.exitCode, 0, reopened.stderr);
    assert.equal(decode(files.get("/input.csv")!).split("\n")[4], ",,,,,,2");
  });
}
