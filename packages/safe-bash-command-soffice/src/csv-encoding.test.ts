import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const fixtures = {
  xlsx: createStoredZipArchive({ "xl/worksheets/sheet1.xml": encode('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>café;“€”😀</t></is></c></row></sheetData></worksheet>') }),
  ods: createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row><table:table-cell office:value-type="string"><text:p>café;“€”😀</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>')
  })
};
for (const [extension, input] of Object.entries(fixtures)) {
  for (const [token, hex] of [["", "636166c3a93be2809ce282ace2809df09f98800a"], ["76", "636166c3a93be2809ce282ace2809df09f98800a"], ["1", "636166e93b9380943f0a"], ["12", "636166e93b3f3f3f3f0a"], ["65535", "fffe630061006600e9003b001c20ac201d203dd800de0a00"]]) {
    for (const mode of ["sync", "async", "file"]) {
      if (extension === "ods" && mode === "sync") continue;
      test(`${extension} CSV charset ${token || "default"} (${mode})`, async () => {
        const path = `/input.${extension}`, args = ["--convert-to", `csv:Text - txt - csv (StarCalc):44,34,${token}`, path];
        const files = new Map([[path, input]]);
        if (mode === "file") {
          const filesystem = createMemoryFuseFileSystem();
          await writeFuseFile(filesystem, path, input);
          let stderr = "";
          const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
          assert.equal(result.exitCode, 0, stderr);
          files.set("/input.csv", await readFuseFile(filesystem, "/input.csv"));
        } else {
          const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
        }
        assert.equal(Buffer.from(files.get("/input.csv")!).toString("hex"), hex);
      });
    }
  }
}

for (const token of ["76", "1", "12", "65535"]) test(`retained CSV encodes long quoted cells once (${token})`, async () => {
  const text = "a".repeat(4095) + "é😀" + "é".repeat(9000);
  const input = createStoredZipArchive({ "xl/worksheets/sheet1.xml": encode(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c><c r="B1" t="inlineStr"><is><t>tail</t></is></c></row></sheetData></worksheet>`) });
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.xlsx", input);
  const result = await runSofficeFileCli(["--convert-to", `csv:Text - txt - csv (StarCalc):59,34,${token},1,,0,true,true,false,false,false,0,false,true`, "/input.xlsx"], {
    filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} }
  });
  assert.equal(result.exitCode, 0);
  const output = '"' + text + '";"tail"\n';
  const expected = token === "76" ? Buffer.from("\ufeff" + output)
    : token === "65535" ? Buffer.concat([Buffer.from([255, 254]), Buffer.from(output, "utf16le")]) : Buffer.from(output.replace("😀", "?"), "latin1");
  assert.deepEqual(await readFuseFile(filesystem, "/input.csv"), new Uint8Array(expected));
});
