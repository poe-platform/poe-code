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
async function variant(change: (content: string) => string, name = "rectangle") {
  const entries = readZipArchiveEntries(await fixture(name));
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
  for (const name of ["stroke", "outline"]) it(`retains the recorded ODP rectangle ${name} (${route})`, async () => {
    const control = (await convert(await fixture("control"), route))!;
    const pdf = (await convert(await fixture(name), route))!;
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(display.glyphs, control.getPage(0).evaluateDisplayList().glyphs);
    assert.equal(display.paths.length, 1);
    const path = display.paths[0]!;
    assert.deepEqual(path.segments, [{kind: "rect", x: 72, y: 396, width: 144, height: 72}]);
    assert.deepEqual(path.fillColor, name === "stroke" ? {r: 1, g: 0, b: 0} : undefined);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
    // Recorded LibreOffice WASM converts the authored 2 pt to 2.01256 pt.
    assert.ok(Math.abs(path.strokeWidth! - 2.01256) < 0.02);
  });
  it(`inherits rectangle outlines and honors child overrides (${route})`, async () => {
    const entries = readZipArchiveEntries(await fixture("outline"));
    const decode = (name: string) => new TextDecoder().decode(entries.get(name));
    entries.set("styles.xml", new TextEncoder().encode(decode("styles.xml").replace('<office:styles/>',
      '<office:styles><style:default-style style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="solid" svg:stroke-width="3pt" svg:stroke-color="#00ff00"/></style:default-style><style:style style:name="Parent" style:family="graphic"><style:graphic-properties svg:stroke-color="#0000ff"/></style:style></office:styles>')));
    entries.set("content.xml", new TextEncoder().encode(decode("content.xml")
      .replace('<style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="none" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt"/></style:style>',
        '<style:style style:name="G" style:family="graphic" style:parent-style-name="Parent"/><style:style style:name="Override" style:family="graphic" style:parent-style-name="G"><style:graphic-properties svg:stroke-color="#ff0000" svg:stroke-width="5pt"/></style:style><style:style style:name="Hidden" style:family="graphic" style:parent-style-name="G"><style:graphic-properties draw:stroke="none"/></style:style>')
      .replace('</draw:page>', ['Override', 'Hidden', 'G', 'Default'].map((style, index) => `<draw:rect draw:style-name="${style}" svg:x="${100 + index * 100}pt" svg:y="180pt" svg:width="50pt" svg:height="20pt"/>`).join('') + '</draw:page>')));
    const pdf = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route))!;
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    assert.equal(paths.length, 4);
    assert.deepEqual(paths.map(path => path.strokeColor), [{r: 0, g: 0, b: 1}, {r: 1, g: 0, b: 0}, {r: 0, g: 0, b: 1}, {r: 0, g: 1, b: 0}]);
    assert.deepEqual(paths.map(path => path.strokeWidth), [3, 5, 3, 3]);
    assert.ok(paths.every(path => path.fillColor === undefined));
    assert.deepEqual(paths[1]!.segments, [{kind: "rect", x: 100, y: 340, width: 50, height: 20}]);
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  });
  it(`retains a zero-width hairline outline (${route})`, async () => {
    const pdf = (await convert(await variant(xml => xml.replace('svg:stroke-width="2pt"', 'svg:stroke-width="0pt"'), "outline"), route))!;
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    assert.equal(paths.length, 1);
    assert.deepEqual(paths[0]!.strokeColor, {r: 0, g: 0, b: 1});
    assert.equal(paths[0]!.strokeWidth, 0);
  });
  for (const properties of ['svg:stroke-width="-2pt"', 'svg:stroke-color="#oops"'])
    it(`rejects invalid rectangle outline ${properties} before replacing output (${route})`, async () => {
      await convert(await variant(xml => xml.replace('svg:stroke-width="2pt"', properties).replace('svg:stroke-color="#0000ff"', ''), "outline"), route, new TextEncoder().encode("previous output"));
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

for (const mode of ["cancel", "budget"] as const) it(`keeps rectangle outline output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = await fixture("outline"), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
