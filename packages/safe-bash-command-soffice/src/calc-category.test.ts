import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/chart2dump/data/normal_column_chart.ods.
const original = readFileSync(new URL("./fixtures/normal_column_chart.ods", import.meta.url));

it("aligns the original two-level column categories with the one-row control through both APIs", async () => {
  assert.equal(createHash("sha256").update(original).digest("hex"), "99fb5e2958e3427f2064778a5e72982a42b48bce84a1e33bda501d0d9596ede3");
  let reference: Uint8Array | undefined;
  for (const control of [true, false]) for (const route of ["command", "buffered"]) {
    const entries = readZipArchiveEntries(original);
    if (control) entries.set("Object 1/content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("Object 1/content.xml")!)
      .replace("Mo_példa_06_a.E9:Mo_példa_06_a.G10", "Mo_példa_06_a.E10:Mo_példa_06_a.G10")));
    const source = control ? createStoredZipArchive(Object.fromEntries(entries)) : original;
    const files = new Map([["/input.ods", source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", source);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "buffered" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    assert.equal(PdfDocument.load(output).pageCount, 2);
    if (reference) assert.ok(Buffer.from(output).equals(reference), `${route}, control=${control}: category levels must not add observation slots`);
    reference = output;
  }
});

for (const kind of ["bar", "line"]) for (const orientation of ["rows", "columns"]) for (const parents of [false, true]) {
  it(`keeps category levels and blank observations (${kind}, ${orientation}, parents=${parents})`, async t => {
    const encode = (value: string) => new TextEncoder().encode(value);
    const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
    const matrix = [[parents ? "2026" : "", "", parents ? "2027" : ""], ["Q1", "", "Q3"], [1, 2, 3]];
    const rows = orientation === "rows" ? matrix : matrix[0]!.map((_, i) => matrix.map(row => row[i]!));
    const source = createStoredZipArchive({
      mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
      "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:spreadsheet><table:table table:name="Data"><table:shapes><draw:frame svg:x="0pt" svg:y="60pt" svg:width="300pt" svg:height="180pt"><draw:object xlink:href="./Object 1"/></draw:frame></table:shapes>${rows.map(row => `<table:table-row>${row.map(value => typeof value === "number" ? `<table:table-cell office:value-type="float" office:value="${value}"/>` : `<table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell>`).join("")}</table:table-row>`).join("")}</table:table></office:spreadsheet></office:body></office:document-content>`),
      "Object 1/content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="plot" style:family="chart"><style:chart-properties chart:series-source="${orientation}"/></style:style></office:automatic-styles><office:body><office:chart><chart:chart chart:class="chart:${kind}"><chart:plot-area chart:style-name="plot"><chart:axis chart:dimension="x"><chart:categories table:cell-range-address="Data.A1:Data.${orientation === "rows" ? "C2" : "B3"}"/></chart:axis><chart:series chart:values-cell-range-address="Data.${orientation === "rows" ? "A3:Data.C3" : "C1:Data.C3"}"/></chart:plot-area></chart:chart></office:chart></office:body></office:document-content>`)
    });
    const labels: { label: string; x: number }[] = [];
    const drawText = PdfPage.prototype.drawText;
    t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
      if (this.width === 300 && args[1]?.y === 24) labels.push({ label: args[0], x: args[1].x! });
      return drawText.apply(this, args);
    });
    const files = new Map([["/input.ods", source]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(labels.map(item => item.label), parents ? ["2026 / Q1", "", "2027 / Q3"] : ["Q1", "", "Q3"]);
    for (const [i, item] of labels.entries()) assert.ok(Math.abs(item.x + item.label.length * 2 - (43 + (i + 0.5) / 3 * 241)) < 0.001,
      "each label stays centered on its observation, including the blank middle slot");
  });
}
