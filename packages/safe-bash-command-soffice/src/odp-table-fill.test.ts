import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
function deck(styles: string, names: string[], defaults = "") {
  const cells = names.map((name, i) => `<table:table-cell table:style-name="${name}"><text:p>${String.fromCharCode(65 + i)}</text:p></table:table-cell>`).join("");
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:fo="fo" xmlns:svg="svg" xmlns:table="table" xmlns:text="text"><office:automatic-styles><style:style style:name="Frame" style:family="graphic"><style:graphic-properties draw:fill="none"/></style:style>${styles}</office:automatic-styles><office:body><office:presentation><draw:page><draw:frame draw:style-name="Frame" svg:x="72pt" svg:y="72pt" svg:width="288pt" svg:height="144pt"><table:table><table:table-row>${cells}</table:table-row></table:table></draw:frame></draw:page></office:presentation></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:fo="fo"><office:styles>${defaults}</office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odp"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
const style = (name: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="table-cell"${parent ? ` style:parent-style-name="${parent}"` : ""}>${properties}</style:style>`;
const solid = (color: string) => `<style:graphic-properties draw:fill="solid" draw:fill-color="#${color}"/>`;
const fills = (display: Awaited<ReturnType<typeof convert>>) => display.paths.filter(path => path.fillColor);

it("paints the supplied red ODP cell fills inside the existing cells without changing searchable text", async () => {
  const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odp-table-fill/odp-table-${name}.odp`, import.meta.url)));
  const plain = await convert(fixture("plain")), red = await convert(fixture("red"));
  assert.deepEqual(fills(plain), []);
  assert.deepEqual(fills(red).map(path => path.fillColor), Array(4).fill({r: 1, g: 0, b: 0}));
  assert.deepEqual(red.glyphs, plain.glyphs);
  assert.equal(red.glyphs.map(glyph => glyph.unicode).join(""), "A1B1A2B2");
  const rows = plain.paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
  assert.equal(rows.length, 2);
  assert.deepEqual(fills(red).map(path => path.segments), rows.flatMap(row => [0, 1].map(column => [{
    kind: "rect", x: row.x + column * row.width / 2, y: row.y, width: row.width / 2, height: row.height
  }])));
});

it("resolves distinct inherited cell colors and explicit transparent overrides before painting text", async () => {
  const display = await convert(deck(
    style("Red", "", "Parent") + style("Green", '<style:graphic-properties draw:fill-color="#00ff00"/>', "Parent") +
    style("Blue", '<style:table-cell-properties fo:background-color="#0000ff"/>', "Parent") +
    style("None", '<style:graphic-properties draw:fill="none"/>', "Parent") +
    style("Transparent", '<style:table-cell-properties fo:background-color="transparent"/>', "Parent"),
    ["Red", "Green", "Blue", "None", "Transparent", "Unstyled"], style("Parent", solid("ff0000"))));
  assert.deepEqual(fills(display).map(path => path.fillColor), [{r: 1, g: 0, b: 0}, {r: 0, g: 1, b: 0}, {r: 0, g: 0, b: 1}]);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ABCDEF");
  const firstGlyph = display.operations!.findIndex(operation => operation.kind === "glyph");
  assert.equal(display.operations!.slice(0, firstGlyph).filter(operation => operation.kind === "path" && operation.value.fillColor).length, 3);
  assert.equal(display.operations!.slice(firstGlyph).filter(operation => operation.kind === "path" && operation.value.fillColor).length, 0);
});

it("inherits the table-cell default fill without using graphic defaults", async () => {
  const input = deck(style("None", '<style:graphic-properties draw:fill="none"/>'), ["Unstyled", "None"],
    `<style:default-style style:family="table-cell">${solid("000000")}</style:default-style><style:default-style style:family="graphic">${solid("ff0000")}</style:default-style>`);
  assert.deepEqual(fills(await convert(input)).map(path => path.fillColor), [{r: 0, g: 0, b: 0}]);
});

for (const failure of ["budget", "cancel", "cycle", "color"] as const) it(`keeps source and existing PDF intact on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck(style("Cell", solid(failure === "color" ? "invalid" : "ff0000"), failure === "cycle" ? "Cell" : ""), ["Cell"]);
  const previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel cell fill conversion"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cycle" || failure === "color") assert.notEqual((await conversion).exitCode, 0);
    else await assert.rejects(conversion);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await backing.destroy(); }
});
