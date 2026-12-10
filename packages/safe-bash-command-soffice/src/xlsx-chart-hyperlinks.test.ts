import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, mkdirFusePath } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0):
// sc/qa/unit/data/xlsx/chart_hyperlink.xlsx, unmodified Excel-authored fixture.
const original = readFileSync(new URL("./fixtures/chart_hyperlink.xlsx", import.meta.url));

it("prints all three charts with internal and external drawing hyperlinks through both APIs", async () => {
  assert.equal(createHash("sha256").update(original).digest("hex"), "b6dc58cd4e3d357e429ffc1cf16cdea1bf909593f1fc8d939f0a5fbac8218b08");
  let reference: Uint8Array | undefined;
  for (const control of [false, true]) for (const route of ["buffered", "command"]) {
    const entries = readZipArchiveEntries(original);
    const name = "xl/drawings/_rels/drawing1.xml.rels";
    if (control) entries.set(name, new TextEncoder().encode(new TextDecoder().decode(entries.get(name)!)
      .replace('Target="#Sheet2!A1"', 'Target="#Sheet2!A1" TargetMode="External"')));
    const input = control ? createStoredZipArchive(Object.fromEntries(entries)) : original;
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "buffered" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 3);
    for (let page = 0; page < pdf.pageCount; page++) assert.ok(pdf.getPage(page).evaluateDisplayList().images.length > 0, "each page paints its chart");
    if (reference) assert.deepEqual(output, reference);
    reference = output;
  }
});

for (const route of ["buffered", "command"]) for (const failure of ["package target", "unsupported drawing export"]) {
  it(`keeps destinations untouched on ${failure} (${route})`, async () => {
    const entries = readZipArchiveEntries(original);
    if (failure === "package target") {
      const name = "xl/drawings/_rels/drawing1.xml.rels";
      entries.set(name, new TextEncoder().encode(new TextDecoder().decode(entries.get(name)!).replace("../charts/chart1.xml", "../../../escape.xml")));
    }
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const extension = failure === "package target" ? "pdf" : "xlsx";
    for (const existing of [false, true]) {
      const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      const destination = `/out/input.${extension}`, sentinel = new TextEncoder().encode("existing destination");
      if (existing) { files.set(destination, sentinel); await mkdirFusePath(fs, "/out", { recursive: true }); await writeFuseFile(fs, destination, sentinel); }
      const args = ["--convert-to", extension, "--outdir", "/out", "/input.xlsx"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 1);
      assert.ok(("stderr" in result ? result.stderr : stderr).includes(failure === "package target" ? "relationship escapes package" : "drawing"));
      if (existing) assert.deepEqual(route === "buffered" ? files.get(destination) : await readFuseFile(fs, destination), sentinel);
      else if (route === "buffered") assert.equal(files.has(destination), false);
      else await assert.rejects(readFuseFile(fs, destination));
    }
  });
}
