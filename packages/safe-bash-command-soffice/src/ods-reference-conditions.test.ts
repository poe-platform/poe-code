import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core sc/qa/extras/testdocuments/cond_format_merge.ods
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
for (const representation of ["original", "legacy", "calcext"]) {
  for (const control of ["reference", "changed dependency", "literal", "relative base"]) {
    it(`prints ODS reference comparisons: ${representation}, ${control}`, async () => {
      const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/cond_format_merge.ods", import.meta.url)));
      let content = new TextDecoder().decode(entries.get("content.xml")!);
      if (representation === "legacy") {
        const start = content.indexOf("<calcext:conditional-formats>");
        const end = content.indexOf("</calcext:conditional-formats>") + "</calcext:conditional-formats>".length;
        content = content.slice(0, start) + content.slice(end);
      }
      if (representation === "calcext") {
        while (content.includes("<style:map ")) {
          const start = content.indexOf("<style:map "), end = content.indexOf("/>", start) + 2;
          content = content.slice(0, start) + content.slice(end);
        }
      }
      if (control === "changed dependency") content = content.replace('office:value="42"', 'office:value="43"');
      if (control === "literal") content = content.replaceAll("[.$B$1]", "42").replaceAll("[.B1]", "42");
      // Move the base one row up: relative B1 now reads B2=43, while $B$1 stays 42.
      if (control === "relative base") content = content.replaceAll('base-cell-address="Sheet1.F4"', 'base-cell-address="Sheet1.F3"')
        .replaceAll('base-cell-address="Sheet1.F2"', 'base-cell-address="Sheet1.F1"');
      entries.set("content.xml", new TextEncoder().encode(content));
      const input = createStoredZipArchive(Object.fromEntries(entries));
      let reference: Uint8Array | undefined;
      for (const route of ["async", "command"]) {
        const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.ods", input);
        const args = ["--headless", "--convert-to", "pdf", "/input.ods"];
        let stderr = "";
        const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const output = route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const display = pdf.getPage(0).evaluateDisplayList();
        // Blank D-column conditions have separate coverage; inspect only column F.
        const fills = display.paths.filter(path => path.fillColor && path.segments[0]?.kind === "move"
          && Math.round(path.segments[0].x) === 379);
        assert.equal(fills.length, control === "relative base" ? 1 : 2);
        const positions = fills.map(fill => {
          const move = fill.segments[0]!;
          assert.equal(move.kind, "move");
          return [Math.round(move.x), Math.round(move.y)];
        });
        assert.deepEqual(positions, control === "changed dependency" ? [[379, 725], [379, 700]]
          : control === "relative base" ? [[379, 738]] : [[379, 738], [379, 712]],
        "only the expected F-column rows receive fills");
        for (const fill of fills) assert.deepEqual([fill.fillColor!.r, fill.fillColor!.g, fill.fillColor!.b].map(c => Math.round(c * 255)), [237, 28, 36]);
        if (reference) assert.deepEqual(output, reference);
        reference = output;
      }
    });
  }
}
