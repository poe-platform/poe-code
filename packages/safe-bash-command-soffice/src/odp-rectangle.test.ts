import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

async function fixture(name = "rectangle") {
  return new Uint8Array(await readFile(new URL(`./fixtures/odp-rectangle/${name}.odp`, import.meta.url)));
}
async function variant(change: (content: string) => string) {
  const entries = readZipArchiveEntries(await fixture());
  entries.set("content.xml", new TextEncoder().encode(change(new TextDecoder().decode(entries.get("content.xml")))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    if (previous) await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    if (!previous) assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    const output = await readFuseFile(fs, "/input.pdf");
    if (previous) { assert.notEqual(result.exitCode, 0); assert.deepEqual(output, previous); return; }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); }
}
for (const route of ["command", "file"] as const) {
  for (const name of ["control", "rectangle"]) it(`preserves the recorded ODP ${name} drawing (${route})`, async () => {
    const pdf = (await convert(await fixture(name), route))!;
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    assert.equal(paths.length, name === "control" ? 0 : 1);
    if (name === "rectangle") {
      // Recorded LibreOffice WASM bounds use a top-left origin: (72,72)..(216,144).
      assert.deepEqual(paths[0]!.segments, [{kind: "rect", x: 72, y: 396, width: 144, height: 72}]);
      assert.deepEqual(paths[0]!.fillColor, {r: 1, g: 0, b: 0});
      assert.equal(paths[0]!.strokeColor, undefined);
    }
  });
  for (const properties of ['draw:fill="none"', 'draw:fill="solid" draw:opacity="0%"'])
    it(`does not paint transparent rectangle ${properties} (${route})`, async () => {
      const pdf = (await convert(await variant(xml => xml.replace('draw:fill="solid"', properties)), route))!;
      assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 0);
      assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
    });
  it(`keeps shifted and scaled rectangle geometry and inherited fill (${route})`, async () => {
    const pdf = (await convert(await variant(xml => xml
      .replace('style:name="G" style:family="graphic"', 'style:name="Parent" style:family="graphic"')
      .replace('</office:automatic-styles>', '<style:style style:name="G" style:family="graphic" style:parent-style-name="Parent"/></office:automatic-styles>')
      .replace('svg:x="1in" svg:y="1in" svg:width="2in" svg:height="1in"', 'svg:x="3in" svg:y="2in" svg:width="3in" svg:height="2in"')), route))!;
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    assert.equal(paths.length, 1);
    assert.deepEqual(paths[0]!.segments, [{kind: "rect", x: 216, y: 252, width: 216, height: 144}]);
    assert.deepEqual(paths[0]!.fillColor, {r: 1, g: 0, b: 0});
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  });
  it(`paints small rectangles without applying text-frame padding (${route})`, async () => {
    const pdf = (await convert(await variant(xml => xml.replace('svg:width="2in" svg:height="1in"', 'svg:width="2pt" svg:height="1pt"')), route))!;
    assert.deepEqual(pdf.getPage(0).evaluateDisplayList().paths[0]!.segments, [{kind: "rect", x: 72, y: 467, width: 2, height: 1}]);
  });
  it(`keeps shape-only slides and resets opacity between drawings (${route})`, async () => {
    const pdf = (await convert(await variant(xml => xml
      .replace('draw:fill="solid"', 'draw:fill="solid" draw:opacity="50%"')
      .replace('</office:automatic-styles>', '<style:style style:name="Opaque" style:family="graphic" style:parent-style-name="G"><style:graphic-properties draw:fill-color="#0000ff" draw:opacity="100%"/></style:style></office:automatic-styles>')
      .replace('</office:presentation>', '<draw:page draw:master-page-name="Default"><draw:rect draw:style-name="G" svg:x="1in" svg:y="1in" svg:width="2in" svg:height="1in"/><draw:rect draw:style-name="Opaque" svg:x="2in" svg:y="2in" svg:width="1in" svg:height="1in"/></draw:page></office:presentation>')), route))!;
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540], [720, 540]]);
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
    const paths = pdf.getPage(1).evaluateDisplayList().paths;
    assert.deepEqual(paths.map(path => path.fillAlpha), [0.5, 1]);
    assert.deepEqual(paths.map(path => path.fillColor), [{r: 1, g: 0, b: 0}, {r: 0, g: 0, b: 1}]);
    assert.deepEqual(paths[1]!.segments, [{kind: "rect", x: 144, y: 324, width: 72, height: 72}]);
  });
  it(`rejects invalid rectangle geometry before replacing output (${route})`, async () => {
    await convert(await variant(xml => xml.replace('svg:width="2in"', 'svg:width="-2in"')), route, new TextEncoder().encode("previous output"));
  });
}
