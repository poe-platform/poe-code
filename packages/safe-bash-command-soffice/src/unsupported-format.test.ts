import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encoder = new TextEncoder();
const workbook = createStoredZipArchive({
  "xl/worksheets/sheet1.xml": encoder.encode('<worksheet><sheetData><row><c t="inlineStr"><is><t>item</t></is></c><c t="inlineStr"><is><t>qty</t></is></c></row><row><c t="inlineStr"><is><t>widget</t></is></c><c><v>3</v></c></row></sheetData></worksheet>')
});

for (const mode of ["sync", "async", "file"] as const) {
  for (const [name, bytes, formats] of [
    ["book.xlsx", workbook, ["ods", "xls", "fods", "png", "bogus", "ODS:calc8", "bogus:Text"]],
    ["book.docx", createStoredZipArchive({ "word/document.xml": encoder.encode('<w:document><w:p><w:r><w:t>text</w:t></w:r></w:p></w:document>') }), ["csv", "xlsx", "png"]],
    ["book.txt", encoder.encode("plain text"), ["ods", "png", "bogus", "rtf"]],
    ["book.csv", encoder.encode("item,qty\nwidget,3\n"), ["ods", "png"]]
  ] as const) for (const spec of formats) {
    test(`${mode} rejects ${name} export to ${spec} without creating or replacing output`, async () => {
      const format = spec.split(":")[0]!.toLowerCase();
      for (const existing of [false, true]) {
        const input = `/work/${name}`, output = `/work/exports/book.${format}`;
        const original = encoder.encode("existing destination");
        const files = new Map([[input, bytes]]);
        if (existing) files.set(output, original);
        const before = new Map(files);
        const args = ["--headless", "--convert-to", spec, "--outdir", "exports", name];
        let result;
        if (mode === "file") {
          const filesystem = new MemoryFileSystem();
          await filesystem.mkdir("/work/exports", { recursive: true });
          for (const [path, bytes] of files) await filesystem.writeFile(path, bytes);
          let stdout = "", stderr = "";
          const status = await runSofficeFileCli(args, { filesystem, cwd: "/work",
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          result = { ...status, stdout, stderr };
          if (existing) assert.deepEqual(await filesystem.readFile(output), original);
          else assert.equal(await filesystem.stat(output).catch(() => undefined), undefined);
          assert.deepEqual(await filesystem.readFile(input), bytes);
          assert.deepEqual((await filesystem.readdir("/work/exports")).map(entry => entry.name), existing ? [`book.${format}`] : []);
        } else {
          result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files, "/work");
          assert.deepEqual(files, before);
        }
        assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: `Error: no export filter for ${output} found, aborting.\n` });
      }
    });
  }
}

for (const run of [runSofficeCliSync, runSofficeCli]) {
  test(`${run.name} preserves PDF-to-PNG support`, async () => {
    const pdf = PdfDocument.create();
    pdf.addPage({ width: 10, height: 10 });
    const files = new Map([["/page.pdf", pdf.save()]]);
    const result = await run(["--convert-to", "png", "/page.pdf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual([...files.get("/page.png")!.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  });
}
