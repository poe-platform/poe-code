import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice/core (MPL-2.0), revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// sc/qa/unit/data/ods/tdf133688_dont_save_precedents_to_xlsx.ods
const original = new Uint8Array(readFileSync(new URL("./fixtures/formula-tracing.ods", import.meta.url)));
assert.equal(createHash("sha256").update(original).digest("hex"), "80f32fc119858ad88dacc7a5b91ceae1b938d34f9bde268669de83f22893533d");
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const entries = readZipArchiveEntries(original);
let content = decode(entries.get("content.xml")), removed = 0;
while (content.includes("<table:detective>")) {
  const start = content.indexOf("<table:detective>"), end = content.indexOf("</table:detective>", start);
  assert.ok(end > start);
  content = content.slice(0, start) + content.slice(end + "</table:detective>".length);
  removed++;
}
assert.ok(removed > 0);
entries.set("content.xml", encode(content));
const control = createStoredZipArchive(Object.fromEntries(entries));

for (const format of ["pdf", "html"]) for (const tracing of [true, false]) {
  it(`checks scalar-only ODS tracing with an alternate namespace prefix (${format}, ${tracing})`, async () => {
    const input = createStoredZipArchive({ "content.xml": encode(`<office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
      <office:body><office:spreadsheet><t:table t:name="Scalar"><t:table-row>
      <t:table-cell office:value-type="float" office:value="42">${tracing ? '<t:detective><t:highlighted-range t:cell-range-address="Scalar.A1" t:direction="to-another-table"/></t:detective>' : ""}</t:table-cell>
      </t:table-row></t:table></office:spreadsheet></office:body></office:document-content>`) });
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/scalar.ods", input);
    let error = "";
    const result = await runSofficeFileCli(["--convert-to", format, "/scalar.ods"], { filesystem:fs,
      stdout: { async write() {} }, stderr: { async write(bytes) { error += decode(bytes); } } });
    assert.equal(result.exitCode, tracing ? 1 : 0, error);
    if (tracing) assert.ok(error.includes("formula-tracing arrows"), error);
  });
}

for (const route of ["buffered", "filesystem", "command"]) for (const format of ["pdf", "html"]) {
  for (const tracing of [true, false]) it(`ODS ${format} ${tracing ? "rejects tracing arrows" : "exports without detective metadata"} (${route})`, async () => {
    const input = tracing ? original : control;
    for (const existing of [false, true]) {
      const saved = encode("existing destination"), path = `/out/input.${format}`;
      const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      await mkdirFusePath(fs, "/out", { recursive: true });
      if (existing) { files.set(path, saved); await writeFuseFile(fs, path, saved); }
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
      let error = "";
      const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { error += decode(bytes); } };
      const result = route === "buffered" ? await runSofficeCli(args, files)
        : route === "filesystem" ? await runSofficeFileCli(args, { filesystem:fs, stdout, stderr })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
      if ("stderr" in result) error = result.stderr;
      const output = route === "buffered" ? files.get(path) : await readFuseFile(fs, path).catch(() => undefined);
      if (tracing) {
        assert.notEqual(result.exitCode, 0);
        assert.ok(error.includes("formula-tracing arrows"), error);
        assert.deepEqual(output, existing ? saved : undefined);
      } else {
        assert.equal(result.exitCode, 0, error);
        assert.ok(output && output.length > saved.length);
        if (format === "html") {
          assert.ok(decode(output).includes("Munkalap1"));
          assert.ok(decode(output).includes("Sheet2"));
        } else assert.ok(decode(output).startsWith("%PDF-"));
      }
      assert.deepEqual(route === "buffered" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
    }
  });
}

for (const format of ["csv", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,-1", "xlsx"]) {
  it(`detective metadata does not affect ${format} cell exports`, async () => {
    const outputs = [];
    for (const input of [original, control]) {
      const files = new Map([["/input.ods", input]]);
      const result = await runSofficeCli(["--convert-to", format, "/input.ods"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      files.delete("/input.ods");
      outputs.push(files);
    }
    if (format === "xlsx") {
      const sheets = outputs.map(files => {
        const parts = readZipArchiveEntries(files.get("/input.xlsx")!);
        return ["xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"].map(path => decode(parts.get(path)));
      });
      assert.deepEqual(sheets[0], sheets[1]);
      assert.ok(sheets[0]![1]!.includes("<f>"), "formulas survive XLSX export");
    } else {
      assert.deepEqual(outputs[0], outputs[1]);
      assert.equal(outputs[0]!.size, format === "csv" ? 1 : 2);
    }
  });
}
