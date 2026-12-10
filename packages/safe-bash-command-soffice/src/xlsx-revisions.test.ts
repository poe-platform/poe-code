import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice core sc/qa/unit/data/xlsx/change-tracking.xlsx (MPL-2.0),
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, SHA256
// 0741653efe2baee21df4e19204172243fbc9f9960a9da21b202ce6f6106e8bf3.
// Edited changes the historical cell1 to before QA; removed strips revision
// parts, relationships and content types. Both keep the current cells unchanged.
for (const variant of ["", "-edited", "-removed"]) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/change-tracking${variant}.xlsx`, import.meta.url)));
  for (const route of ["async", "command", "sync"]) for (const format of ["xlsx", "csv", "html", "pdf"]) for (const existing of format === "xlsx" ? [false, true] : [true]) {
    test(`revision history ${variant || "original"}: ${route} ${format} (existing=${existing})`, async () => {
      const destination = `/out/input.${format}`, previous = new TextEncoder().encode("existing destination");
      const files = new Map([["/input.xlsx", input]]);
      if (existing) files.set(destination, previous);
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/out");
      for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
      let stderr = "";
      const result = route === "command" ? await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }) : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      if ("stderr" in result) stderr = result.stderr;
      const output = route === "command" ? (await readFuseDirectory(fs, "/out")).some(entry => new TextDecoder().decode(entry.name) === `input.${format}`) ? await readFuseFile(fs, destination) : undefined : files.get(destination);
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), input);
      if (route === "sync" && ["xlsx", "pdf"].includes(format) || format === "xlsx" && variant !== "-removed") {
        assert.equal(result.exitCode, 1, stderr);
        assert.ok(stderr.includes(route === "sync" ? "asynchronous" : "tracked-change history"), stderr);
        assert.deepEqual(output, existing ? previous : undefined);
        return;
      }
      assert.equal(result.exitCode, 0, stderr);
      assert.ok(output);
      if (format === "xlsx") {
        assert.ok(readZipArchiveEntries(output).has("xl/workbook.xml"));
        const reopened = new Map([["/saved.xlsx", output]]);
        assert.equal(runSofficeCliSync(["--convert-to", "csv", "/saved.xlsx"], reopened).exitCode, 0);
        assert.equal(new TextDecoder().decode(reopened.get("/saved.csv")), "cell3,cell2\n");
      } else {
        const text = format === "pdf" ? PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("") : new TextDecoder().decode(output);
        assert.ok(text.includes("cell3") && text.includes("cell2"), text);
        assert.ok(!text.includes("cell1") && !text.includes("before QA"), text);
      }
    });
  }
}
