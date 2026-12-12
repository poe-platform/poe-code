import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
it("renders the authored ODP line like the recorded WASM reference", async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odp-line/line.odp", import.meta.url))));
  const reference = PdfDocument.load(new Uint8Array(await readFile(new URL("./fixtures/odp-line/wasm.pdf", import.meta.url))));
  assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "SLIDE 1 marker");
  const lines = display.paths.filter(path => path.strokeColor);
  assert.equal(lines.length, 1);
  const expected = reference.getPage(0).evaluateDisplayList().paths.find(path => path.strokeColor)!;
  assert.deepEqual(lines[0]!.segments, expected.segments);
  assert.deepEqual(lines[0]!.strokeColor, expected.strokeColor);
  assert.ok(Math.abs(lines[0]!.strokeWidth! - expected.strokeWidth!) < 0.02);
  const control = await convert(new Uint8Array(await readFile(new URL("./fixtures/odp-line/control.odp", import.meta.url))));
  assert.equal(control.getPage(0).evaluateDisplayList().paths.filter(path => path.strokeColor).length, 0);
});

for (const [x1, y1, x2, y2] of [[72, 72, 216, 72], [72, 72, 72, 216], [216, 144, 72, 72], [-12, 20, 80, 40]])
it(`preserves line endpoints ${x1},${y1} to ${x2},${y2}, inherited styles and no stroke`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const pdf = await convert(createStoredZipArchive({
    "styles.xml": encode('<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles><style:style style:name="Parent" style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-width="3pt" svg:stroke-color="#123456"/></style:style></office:styles></office:document-styles>'),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent"/><style:style style:name="Hidden" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties draw:stroke="none"/></style:style></office:automatic-styles><office:body><office:presentation>${["Child", "Hidden", "Child"].map(name => `<draw:page><draw:line draw:style-name="${name}" svg:x1="${x1}pt" svg:y1="${y1}pt" svg:x2="${x2}pt" svg:y2="${y2}pt"/></draw:page>`).join("")}</office:presentation></office:body></office:document-content>`)
  }));
  assert.equal(pdf.pageCount, 3);
  for (const page of [0, 2]) {
    const lines = pdf.getPage(page).evaluateDisplayList().paths.filter(path => path.strokeColor);
    assert.equal(lines.length, 1);
    assert.deepEqual(lines[0]!.segments, [{kind: "move", x: x1, y: 792 - y1!}, {kind: "line", x: x2, y: 792 - y2!}]);
    assert.deepEqual(lines[0]!.strokeColor, {r: 0x12 / 255, g: 0x34 / 255, b: 0x56 / 255});
    assert.equal(lines[0]!.strokeWidth, 3);
  }
  assert.equal(pdf.getPage(1).evaluateDisplayList().paths.length, 0);
});

for (const mode of ["cancel", "budget"] as const) it(`keeps ODP line output atomic on ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odp-line/line.odp", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled"), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/deck.odp", input); await writeFuseFile(fs, "/deck.pdf", previous);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
      controller.abort(failure); return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/deck.odp"], {filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}}), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/deck.odp"), input);
  assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["deck.odp", "deck.pdf"]);
});
