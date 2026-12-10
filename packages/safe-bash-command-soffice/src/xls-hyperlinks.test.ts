import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

const original = readFileSync(new URL("../../spreadsheet-format-xls/src/fixtures/with-hyperlink.xls", import.meta.url));
for (const target of ["http://poi.apache.org/", "https://example.test/a"]) for (const route of ["command", "buffered"])
it(`preserves BIFF HLINK destination through ${route}: ${target}`, async () => {
  const input = Buffer.from(original);
  const needle = Buffer.from("http://poi.apache.org/\0", "utf16le");
  const record = input.indexOf(Buffer.from("b80186000400040000000000d0c9ea79", "hex"));
  assert.ok(record >= 0);
  const offset = record + 68;
  assert.ok(offset >= 0);
  assert.deepEqual(input.subarray(offset, offset + needle.length), needle);
  input.set(Buffer.from(target + "\0", "utf16le"), offset);
  const files = new Map<string, Uint8Array>([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xls", input);
  const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.xls"];
  let stderr = "";
  const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const output = route === "buffered" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
  const entries = readZipArchiveEntries(output);
  const xml = (path: string) => new TextDecoder().decode(entries.get(path)!);
  assert.ok(xml("xl/worksheets/_rels/sheet1.xml.rels").includes(`Target="${target}"`));
  const sheet = xml("xl/worksheets/sheet1.xml");
  assert.ok(sheet.includes('<hyperlink ref="A5"'));
  assert.ok(!sheet.includes('<hyperlink ref="A4"'));
  assert.ok(sheet.includes("Foo"));
  assert.ok(sheet.includes("URL is http://poi.apache.org/"));
  for (const name of ["Sheet1", "Sheet2", "Sheet3"]) assert.ok(xml("xl/workbook.xml").includes(`name="${name}"`));
  assert.ok(xml("xl/styles.xml").includes("<u"));
});
