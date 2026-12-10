import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0):
// chart2/qa/extras/data/xlsx/fdo70609.xlsx, unchanged.
// SHA256: 55aa5f2ee2c5814eddcdb7876d01eec23657b9031a46f49de377dbfc50ce335c.
const original = readFileSync(new URL("./fixtures/automatic-scatter-title.xlsx", import.meta.url));
for (const variant of ["original", "renamed", "stale-cache", "explicit", "deleted", "deleted-with-layout", "multiple"]) {
  it(`renders automatic scatter titles through both APIs (${variant})`, async t => {
    const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
    let chart = decode.decode(entries.get("xl/charts/chart1.xml"));
    if (variant === "renamed" || variant === "stale-cache") {
      entries.set("xl/sharedStrings.xml", encode.encode(decode.decode(entries.get("xl/sharedStrings.xml")).replace("col2", "Revenue")));
      if (variant === "renamed") chart = chart.replace("col2", "Revenue");
    }
    if (variant === "explicit") chart = chart.replace("<c:title>", "<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Explicit QA Title</a:t></a:r></a:p></c:rich></c:tx>");
    if (variant.startsWith("deleted")) chart = chart.replace('<c:autoTitleDeleted val="0"/>', '<c:autoTitleDeleted val="1"/>');
    if (variant === "deleted") chart = chart.slice(0, chart.indexOf("<c:title>")) + chart.slice(chart.indexOf("</c:title>") + 10);
    if (variant === "multiple") chart = chart.replace("</c:ser>", "</c:ser>" + chart.slice(chart.indexOf("<c:ser>"), chart.indexOf("</c:ser>") + 8));
    entries.set("xl/charts/chart1.xml", encode.encode(chart));
    const input = variant === "original" ? original : createStoredZipArchive(Object.fromEntries(entries));
    const titles: string[] = [], drawText = PdfPage.prototype.drawText;
    t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
      if (args[1].size === 14) titles.push(args[0]);
      return drawText.apply(this, args);
    });
    let reference: Uint8Array | undefined;
    for (const route of ["async", "command"]) {
      titles.length = 0;
      const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const output = route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
      if (reference) assert.deepEqual(output, reference, "both APIs produce identical PDFs");
      reference = output;
      assert.equal(PdfDocument.load(output).getPage(0).evaluateDisplayList().images.length, 1);
      const expected = variant.startsWith("deleted") ? [] : [variant === "explicit" ? "Explicit QA Title"
        : variant === "multiple" ? "Chart Title" : variant === "renamed" || variant === "stale-cache" ? "Revenue" : "col2"];
      assert.deepEqual(titles, expected);
    }
  });
}
