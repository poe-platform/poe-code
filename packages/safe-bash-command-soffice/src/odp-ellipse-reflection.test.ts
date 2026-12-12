import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { cosNumber, PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odp-ellipse-reflection/${name}`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

function compareOutline(pdf: PdfDocument, reference: PdfDocument) {
  const path = pdf.getPage(0).evaluateDisplayList().paths.find(path => path.strokeColor)!;
  const expected = reference.getPage(0).evaluateDisplayList().paths.find(path => path.strokeColor)!;
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(path.strokeWidth, 2);
  assert.deepEqual(path.dashArray, [8, 4]);
  const endpoints = path.segments.filter(segment => segment.kind === "move" || segment.kind === "cubic");
  const oracleEndpoints = expected.segments.filter(segment => segment.kind === "move" || segment.kind === "cubic").filter((_, i) => i % 3 === 0);
  assert.equal(endpoints.length, 5);
  assert.equal(oracleEndpoints.length, 5);
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 4}));
  const oracle = decodePngImage(reference.getPage(0).renderToPng({scale: 4}));
  assert.equal(raster.width, oracle.width);
  assert.equal(raster.height, oracle.height);
  const blue = (data: Uint8Array, i: number) => data[i]! < 100 && data[i + 1]! < 100 && data[i + 2]! > 200;
  // Recorded source-unit rounding can displace a dash edge by up to 0.75pt.
  const nearby = (data: Uint8Array, i: number) => {
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++)
      if (blue(data, i + (dy * raster.width + dx) * 4)) return true;
    return false;
  };
  let painted = 0, expectedPainted = 0, displaced = 0;
  for (let i = 0; i < raster.data.length; i += 4) {
    const actual = blue(raster.data, i), expected = blue(oracle.data, i);
    if (actual) painted++;
    if (expected) expectedPainted++;
    if (actual && !nearby(oracle.data, i) || expected && !nearby(raster.data, i)) displaced++;
  }
  assert.ok(expectedPainted > 2000);
  assert.ok(Math.abs(painted - expectedPainted) < expectedPainted * 0.05, `painted: ${painted} versus ${expectedPainted}`);
  assert.ok(displaced < expectedPainted * 0.01, `displaced dash pixels: ${displaced} of ${expectedPainted}`);
  endpoints.forEach((point, i) => {
    const oracle = oracleEndpoints[i]!;
    assert.ok(Math.hypot(point.x - oracle.x, point.y - oracle.y) < 0.06, `quarter ${i}: ${JSON.stringify(point)} != ${JSON.stringify(oracle)}`);
  });
}

// Actual LibreOffice WASM 24.8.8.0.0 recordings from converter 2.7.2,
// gitHead b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no native oracle.
for (const route of ["command", "file"] as const)
for (const name of ["reflect-x", "reflect-y", "rotate30", "scale"])
it(`preserves recorded ellipse dash traversal for ${name} (${route})`, async () => {
  const pdf = await convert(await fixture(`${name}.odp`), route);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  compareOutline(pdf, PdfDocument.load(await fixture(`${name}-wasm.pdf`)));
});

async function deck(transform: string, solid = false, shape = "ellipse") {
  const entries = readZipArchiveEntries(await fixture("reflect-x.odp"));
  return createStoredZipArchive({
    "styles.xml": entries.get("styles.xml")!,
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:style="style"><office:automatic-styles><style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="${solid ? "solid" : "none"}" draw:fill-color="#ff0000" draw:stroke="${solid ? "solid" : "dash"}" draw:stroke-dash="TestDash" svg:stroke-color="#0000ff" svg:stroke-width="2pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page draw:master-page-name="Default"><draw:${shape} draw:style-name="G" svg:x="0pt" svg:y="0pt" svg:width="144pt" svg:height="72pt" svg:x1="0pt" svg:y1="0pt" svg:x2="144pt" svg:y2="72pt" draw:transform="${transform}"/></draw:page></office:presentation></office:body></office:document-content>`)
  });
}

for (const reflection of ["reflect-x", "reflect-y", "double"])
it(`preserves painted dashes for ${reflection} combined with rotation`, async () => {
  const angle = reflection === "double" ? Math.PI : Math.PI / 6;
  const c = Math.cos(angle), s = Math.sin(angle);
  const reference = reflection === "double"
    ? PdfDocument.load(new Uint8Array(await readFile(new URL("./fixtures/odp-ellipse-dash/dash-wasm.pdf", import.meta.url))))
    : PdfDocument.load(await fixture(`${reflection}-wasm.pdf`));
  const page = reference.getPage(0), height = reference.extractPages()[0]!.height;
  // Rotate the recorded PDF rigidly: this preserves its painted dash positions.
  const originX = reflection === "double" ? 72 : reflection === "reflect-x" ? 400 : 144;
  const originY = height - (reflection === "double" ? 72 : reflection === "reflect-x" ? 144 : 300);
  page.setContentAst([{kind: "graphics-group", ops: [
    {kind: "state-op", operator: "cm", operands: [c, s, -s, c, 400 - c * originX + s * originY, height - 300 - s * originX - c * originY].map(value => cosNumber(value))},
    ...page.getContentAst()
  ]}]);
  const transform = reflection === "double" ? "scale(-1 -1) translate(400pt 300pt)"
    : `scale(${reflection === "reflect-x" ? "-1 1" : "1 -1"}) rotate(${angle}) translate(400pt 300pt)`;
  compareOutline(await convert(await deck(transform), "command"), reference);
});

it("keeps reflected filled and solid ellipses identical to the same unreflected geometry", async () => {
  const reflected = await convert(await deck("scale(-1 1) translate(400pt 144pt)", true), "command");
  const control = await convert(await deck("translate(256pt 144pt)", true), "command");
  assert.deepEqual(reflected.getPage(0).evaluateDisplayList().paths, control.getPage(0).evaluateDisplayList().paths);
  assert.deepEqual(reflected.getPage(0).renderToPng(), control.getPage(0).renderToPng());
});

it("keeps reflected open lines in authored endpoint order", async () => {
  const pdf = await convert(await deck("scale(-1 1) translate(400pt 144pt)", false, "line"), "command");
  const height = pdf.extractPages()[0]!.height;
  const path = pdf.getPage(0).evaluateDisplayList().paths[0]!;
  assert.deepEqual(path.segments, [{kind: "move", x: 400, y: height - 144}, {kind: "line", x: 256, y: height - 216}]);
  assert.deepEqual(path.dashArray, [8, 4]);
});
