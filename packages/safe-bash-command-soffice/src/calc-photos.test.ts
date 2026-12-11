import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0):
// sc/qa/unit/data/ods/tdf167450_source.ods; XLSX exported by native LibreOffice.
const original = readFileSync(new URL("./fixtures/worksheet-photo.ods", import.meta.url));
assert.equal(createHash("sha256").update(original).digest("hex"), "504fcf4fe3834ed41dd9868dd7ba2d7250aaed427ac6f7539a170725f226f85d");

for (const variant of ["original", "moved", "range", "noimage", "xlsx"]) {
  it(`does not silently drop worksheet photos (${variant})`, async () => {
    const entries = readZipArchiveEntries(original);
    let xml = new TextDecoder().decode(entries.get("content.xml")!);
    if (variant === "moved") xml = xml.replace('svg:x="0cm"', 'svg:x="2cm"');
    if (variant === "range") xml = xml.replace('table:name="Sheet1"', 'table:name="Sheet1" table:print-ranges="Sheet1.A1:Sheet1.H20"');
    if (variant === "noimage") {
      const start = xml.indexOf("<draw:frame"), end = xml.indexOf("</draw:frame>", start) + "</draw:frame>".length;
      assert.ok(start >= 0 && end > start);
      xml = xml.slice(0, start) + xml.slice(end);
    }
    entries.set("content.xml", new TextEncoder().encode(xml));
    const input = variant === "xlsx" ? readFileSync(new URL("./fixtures/worksheet-photo.xlsx", import.meta.url))
      : variant === "original" ? original : createStoredZipArchive(Object.fromEntries(entries));
    const snapshot = Uint8Array.from(input), extension = variant === "xlsx" ? "xlsx" : "ods";
    const previous = new TextEncoder().encode("existing PDF");
    let expectedError: string | undefined;
    for (const route of ["buffered", "command"]) for (const existing of [false, true]) {
      const files = new Map<string, Uint8Array>([[`/input.${extension}`, input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, `/input.${extension}`, input);
      if (existing) {
        files.set("/input.pdf", previous);
        await writeFuseFile(fs, "/input.pdf", previous);
      }
      const args = ["--headless", "--convert-to", "pdf", `/input.${extension}`];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand({
        limits: { maxInputBytes: input.length }
      }).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      const error = "stderr" in result ? result.stderr : stderr;
      assert.equal(result.exitCode, ["noimage", "xlsx"].includes(variant) ? 0 : 1, error);
      if (["noimage", "xlsx"].includes(variant)) {
        assert.equal(error, "");
        const output = route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, variant === "xlsx" ? 1 : 0);
      } else {
        assert.ok(error.includes(`Unsupported ${extension.toUpperCase()} worksheet photo`), error);
        assert.ok(error.includes("Sheet1") && error.includes("PDF export would lose images"), error);
        expectedError ??= error;
        assert.equal(error, expectedError);
        if (existing) {
          assert.deepEqual(files.get("/input.pdf"), previous);
          assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
        } else {
          assert.equal(files.has("/input.pdf"), false);
          await assert.rejects(readFuseFile(fs, "/input.pdf"));
        }
      }
      assert.deepEqual(Uint8Array.from(files.get(`/input.${extension}`)!), snapshot);
      assert.deepEqual(Uint8Array.from(await readFuseFile(fs, `/input.${extension}`)), snapshot);
    }
  });
}
