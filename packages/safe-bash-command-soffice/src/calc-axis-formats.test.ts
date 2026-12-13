import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/chart2dump/data/normal_column_chart.ods.
// SHA256: 99fb5e2958e3427f2064778a5e72982a42b48bce84a1e33bda501d0d9596ede3.
const original = readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url));

for (const kind of ["bar", "line"]) it(`formats ODS ${kind} value axes without changing table formats`, async t => {
  const labels: string[] = [], drawText = PdfPage.prototype.drawText;
  t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
    if (args[1].size === 8) labels.push(args[0].trim());
    return drawText.apply(this, args);
  });
  let tableText: string | undefined, currencyPdf: Uint8Array | undefined;
  for (const variant of ["original", "linked-stale-style", "explicit-currency", "explicit-integer"]) {
    const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
    let xml = decode.decode(entries.get("Object 1/content.xml")!);
    const start = xml.indexOf('<style:style style:name="ch7"'), end = xml.indexOf("</style:style>", start);
    assert.ok(start >= 0 && end > start);
    let style = xml.slice(start, end);
    if (variant === "linked-stale-style" || variant === "explicit-integer") style = style.replace('style:data-style-name="N137"', 'style:data-style-name="N0"');
    if (variant.startsWith("explicit-")) style = style.replace('chart:link-data-style-to-source="true"', 'chart:link-data-style-to-source="false"');
    xml = xml.slice(0, start) + style + xml.slice(end);
    if (kind === "line") xml = xml.replaceAll("chart:bar", "chart:line");
    entries.set("Object 1/content.xml", encode.encode(xml));
    const source = createStoredZipArchive(Object.fromEntries(entries));
    let reference: Uint8Array | undefined;
    // Keep wrapper parity for currency and integer paint in each chart kind.
    for (const route of variant === "original" || variant === "explicit-integer" ? ["bytes", "command"] : ["bytes"]) {
      labels.length = 0;
      const files = new Map([["/input.ods", source]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", source);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
      let stderr = "";
      const result = route === "bytes" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "bytes" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < 2; page++) assert.equal(pdf.getPage(page).evaluateDisplayList().images.length, 1);
      if (reference) assert.deepEqual(output, reference, "command and buffered API produce identical PDFs");
      reference = output;
      const currency = variant !== "explicit-integer";
      assert.ok(labels.includes(currency ? "2,000,000 Ft" : "2000000"), `${variant}: ${JSON.stringify(labels)}`);
      assert.ok(labels.includes(currency ? "- Ft" : "0"), `zero follows the selected axis format: ${JSON.stringify(labels)}`);
      assert.ok(!labels.includes(currency ? "2000000" : "2,000,000 Ft"), "source linking and explicit overrides take precedence");
      const printed = pdf.extractText();
      assert.ok(printed.includes("Ft"), "table currency remains printed");
      if (tableText) assert.equal(printed, tableText, "axis format changes leave table text unchanged");
      tableText = printed;
    }
    if (variant === "original") currencyPdf = reference;
    if (variant === "explicit-integer") assert.notDeepEqual(reference, currencyPdf, "changing the axis format changes the rendered PDF");
  }
});
