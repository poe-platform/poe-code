import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries } from "./index.js";

// https://github.com/apache/poi/blob/52401ba0d834014c098a60873f24022ee401df3f/test-data/spreadsheet/RowFunctionTestCaseData.xls
const input = readFileSync(new URL("./fixtures/RowFunctionTestCaseData.xls", import.meta.url));
test("keeps the BIFF table on three pages through both conversion APIs", async () => {
  assert.equal(createHash("sha256").update(input).digest("hex"), "35ed9e564ddea3f9e57fe8639d921654005478f29692a71a1de54209411c11a7");
  for (const extension of ["xlsx", "pdf"]) {
    let reference: Uint8Array | undefined;
    for (const route of ["buffered", "command"]) {
      const files = new Map([["/input.xls", input as Uint8Array]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xls", input);
      const args = ["--convert-to", extension, "--outdir", "/out", "/input.xls"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const output = route === "buffered" ? files.get(`/out/input.${extension}`)! : await readFuseFile(fs, `/out/input.${extension}`);
      if (reference) assert.deepEqual(extension === "xlsx" ? readZipArchiveEntries(output) : output,
          extension === "xlsx" ? readZipArchiveEntries(reference) : reference);
      reference = output;
      if (extension === "pdf") assert.equal(PdfDocument.load(output).pageCount, 3);
      else {
        const entries = readZipArchiveEntries(output);
        const sheet = parseXml(new TextDecoder().decode(entries.get("xl/worksheets/sheet2.xml")));
        const columns = sheet.children.find(n => n.localName === "cols")!.children;
        for (const [index, expected] of [6.41, 15.99, 49.56, 33.14, 10.28, 11.99, 15.99].entries()) {
          const column = columns.find(n => Number(n.attributes.find(a => a.localName === "min")!.value) === index + 1)!;
          const width = Number(column.attributes.find(a => a.localName === "width")!.value);
          assert.ok(Math.abs(width - expected) < 0.03, `column ${index}: ${width} vs native ${expected}`);
        }
        const reopened = new Map([["/input.xlsx", output]]);
        assert.equal((await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], reopened)).exitCode, 0);
        assert.equal(PdfDocument.load(reopened.get("/input.pdf")!).pageCount, 3);
      }
    }
  }
});
