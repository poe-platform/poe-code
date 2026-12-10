import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, statFusePath, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encoder = new TextEncoder();
const workbook = createStoredZipArchive({
  "xl/worksheets/sheet1.xml": encoder.encode('<worksheet><sheetData><row><c t="inlineStr"><is><t>item</t></is></c><c t="inlineStr"><is><t>qty</t></is></c></row><row><c t="inlineStr"><is><t>widget</t></is></c><c><v>3</v></c></row></sheetData></worksheet>')
});

for (const mode of ["sync", "async", "file", "command"] as const) {
  for (const [name, bytes, formats] of [
    ["book.xls", new Uint8Array(readFileSync(new URL("./fixtures/SimpleWithPrintArea.xls", import.meta.url))), ["pdf:not_a_real_filter", "csv:not_a_real_filter"]],
    ["book.xlsx", workbook, ["ods", "xls", "fods", "png", "bogus", "ODS:calc8", "bogus:Text", "pdf:not_a_real_filter", "csv:not_a_real_filter", "pdf:impress_pdf_Export", "xlsx:not_a_real_filter", "xlsx:calc Office Open XML", "pdf:Writer_pdf_Export", "csv:not_a_real_filter:44,34,76,1,,,,,false,,,-1"]],
    ["book.docx", createStoredZipArchive({ "word/document.xml": encoder.encode('<w:document><w:p><w:r><w:t>text</w:t></w:r></w:p></w:document>') }), ["csv", "xlsx", "png"]],
    ["book.txt", encoder.encode("plain text"), ["ods", "png", "bogus", "rtf", "txt:not_a_real_filter", "pdf:calc_pdf_Export", "html:not_a_real_filter", "docx:not_a_real_filter", "pdf:Writer_pdf_Export"]],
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
        if (mode === "file" || mode === "command") {
          const filesystem = createMemoryFuseFileSystem();
          await mkdirFusePath(filesystem, "/work/exports", { recursive: true });
          for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
          let stdout = "", stderr = "";
          const io = {
            stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          };
          const status = mode === "file" ? await runSofficeFileCli(args, { filesystem:filesystem, cwd: "/work", ...io })
            : await createSofficeCommand().execute({ command: "soffice", cwd: "/work", env: {}, fs:filesystem,
              ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
          result = { ...status, stdout, stderr };
          if (existing) assert.deepEqual(await readFuseFile(filesystem, output), original);
          else assert.equal(await statFusePath(filesystem, output).catch(() => undefined), undefined);
          assert.deepEqual(await readFuseFile(filesystem, input), bytes);
          assert.deepEqual((await readFuseDirectory(filesystem, "/work/exports")).map(entry => new TextDecoder().decode(entry.name)), existing ? [`book.${format}`] : []);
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

for (const mode of ["sync", "async", "file", "command"] as const) for (const name of ["book.csv", "book.xls"]) {
  if (mode === "sync" && name.endsWith(".xls")) continue;
  for (const spec of ["csv", "csv:", "csv:Text - txt - csv (StarCalc):59,34,76,1", "pdf", "pdf:calc_pdf_Export", "pdf:writer_pdf_Export", 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"1"}}', "html:HTML (StarCalc)", "xlsx", "xlsx:Calc MS Excel 2007 XML", "xlsx:Calc Office Open XML"]) {
    test(`${mode} accepts ${name} export to ${spec} and retains filter options`, async () => {
      const input = name.endsWith(".xls") ? new Uint8Array(readFileSync(new URL("./fixtures/SimpleWithPrintArea.xls", import.meta.url))) : encoder.encode("item,qty\nwidget,3\n");
      const files = new Map([[`/${name}`, input]]);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, `/${name}`, input);
      const args = ["--convert-to", spec, `/${name}`];
      let stderr = "";
      const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : mode === "file" ? await runSofficeFileCli(args, { filesystem:fs, ...io })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const format = spec.split(":")[0]!;
      const output = mode === "sync" || mode === "async" ? files.get(`/book.${format}`)! : await readFuseFile(fs, `/book.${format}`);
      if (format === "csv" && name.endsWith(".csv")) assert.equal(new TextDecoder().decode(output), spec.includes(":59") ? '"item";"qty"\n"widget";3\n' : "item,qty\nwidget,3\n");
      else if (format === "csv" || format === "html") assert.ok(output.length > 0);
      else if (format === "pdf") assert.equal(PdfDocument.load(output).pageCount, 1);
      else assert.equal(new TextDecoder().decode(output.subarray(0, 2)), "PK");
    });
  }
}
