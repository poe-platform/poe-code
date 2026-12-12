import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function shape(join: string, width = 12, dash = "solid", transform = "", reference = 0, alpha = 100000) {
  return `<p:sp><p:spPr><a:xfrm ${transform}><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:noFill/>
    <a:ln w="${width * 12700}"><a:solidFill><a:srgbClr val="0000FF"><a:alpha val="${alpha}"/></a:srgbClr></a:solidFill><a:prstDash val="${dash}"/>${join}</a:ln>
    </p:spPr><p:style><a:lnRef idx="${reference}"/></p:style></p:sp>`;
}
function deck(shapes: string, theme = "") {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/_rels/presentation.xml.rels": encode('<Relationships><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "ppt/theme/theme1.xml": encode(`<a:theme xmlns:a="a"><a:themeElements><a:fmtScheme><a:lnStyleLst>${theme}</a:lnStyleLst></a:fmtScheme></a:themeElements></a:theme>`),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2, source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Same 72,72,144,72pt rectangle.
for (const width of [6, 12]) for (const join of ["default", "round", "bevel", "miter"])
for (const dash of ["solid", "dash"]) it(`retains ${width}pt ${join} ${dash} outline and painted corners`, async () => {
  const input = deck(shape(join === "default" ? "" : `<a:${join}${join === "miter" ? ' lim="800000"' : ''}/>`, width, dash));
  const page = await convert(input);
  const oracle = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/pptx-outline-joins/${width}-${join}-${dash}.pdf`, import.meta.url)))).getPage(0);
  const paths = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.equal(paths.length, 1);
  const outline = paths[0]!, expected = oracle.evaluateDisplayList().paths.find(path => path.strokeColor)!;
  assert.equal(outline.lineJoin ?? 0, expected.lineJoin ?? 0);
  assert.equal(outline.lineJoin ?? 0, join === "miter" ? 0 : join === "bevel" ? 2 : 1);
  assert.equal(outline.strokeWidth, width);
  assert.equal(outline.strokeAlpha, 1);
  assert.deepEqual(outline.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(outline.fillColor, undefined);
  for (const [index, length] of (outline.dashArray ?? []).entries())
    assert.ok(Math.abs(length - expected.dashArray![index]!) < 0.001);
  // Crop the complete outline at 4px/pt; source rounding is below one pixel.
  const options = {scale: 4, cropRect: {x: 240, y: 240, width: 672, height: 384}};
  const actual = decodePngImage(page.renderToPng(options)), reference = decodePngImage(oracle.renderToPng(options));
  assert.equal(actual.width, reference.width);
  assert.equal(actual.height, reference.height);
  const blue = (data: Uint8Array, pixel: number) => data[pixel * 4]! < 100 && data[pixel * 4 + 1]! < 100 && data[pixel * 4 + 2]! > 200;
  let painted = 0, displaced = 0;
  for (let y = 1; y < actual.height - 1; y++) for (let x = 1; x < actual.width - 1; x++) {
    const pixel = y * actual.width + x;
    if (blue(actual.data, pixel)) painted++;
    for (const [from, to] of [[actual.data, reference.data], [reference.data, actual.data]]) {
      if (!blue(from!, pixel) || blue(to!, pixel)) continue;
      let nearby = false;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) nearby ||= blue(to!, pixel + dy * actual.width + dx);
      if (!nearby) displaced++;
    }
  }
  assert.ok(painted > 10000);
  assert.equal(displaced, 0, "painted mask differs by more than 0.25pt");
});

for (const route of ["command", "file"] as const)
it(`resolves theme joins and direct overrides independently through rotation/reflection (${route})`, async () => {
  const controls = [
    {join: "", reference: 2, expected: 2, limit: 10},
    {join: "<a:round/>", reference: 2, expected: 1, limit: 10},
    {join: '<a:miter lim="200000"/>', reference: 2, expected: 0, limit: 2},
    {join: "", reference: 3, expected: 0, limit: 3},
    {join: "<a:miter/>", reference: 3, expected: 0, limit: 8},
    {join: "<a:bevel/>", reference: 1, expected: 2, limit: 10},
    {join: "", reference: 1, expected: 1, limit: 10},
    {join: "", reference: 0, expected: 1, limit: 10},
    {join: "", reference: 99, expected: 1, limit: 10}
  ];
  const theme = '<a:ln><a:round/></a:ln><a:ln><a:bevel/></a:ln><a:ln><a:miter lim="300000"/></a:ln>';
  for (const transform of ['', 'rot="5400000"', 'flipV="1"', 'flipH="1" flipV="1" rot="1800000"']) {
    const page = await convert(deck(controls.map(control => shape(control.join, 12, "dash", transform, control.reference, 50000)).join(""), theme), route);
    const paths = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
    assert.equal(paths.length, controls.length);
    paths.forEach((path, index) => {
      const control = controls[index]!;
      assert.equal(path.lineJoin ?? 0, control.expected);
      assert.equal(path.miterLimit ?? 10, control.limit);
      assert.equal(path.strokeWidth, 12);
      assert.equal(path.strokeAlpha, 0.5);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
      assert.deepEqual(path.segments, paths[0]!.segments);
      assert.deepEqual(path.dashArray, paths[0]!.dashArray);
    });
  }
});

it("clips tight miters and restores the next shape's miter limit", async () => {
  const limited = await convert(deck(shape('<a:miter lim="100000"/>')));
  const bevel = await convert(deck(shape('<a:bevel/>')));
  const options = {scale: 4, cropRect: {x: 240, y: 240, width: 128, height: 128}};
  assert.deepEqual(limited.renderToPng(options), bevel.renderToPng(options), "a 1x miter limit bevels the right-angle corner");
  const paths = (await convert(deck(shape('<a:miter lim="100000"/>') + shape('<a:miter/>')))).evaluateDisplayList().paths;
  assert.deepEqual(paths.map(path => path.miterLimit), [1, 8]);
});

for (const mode of ["limit", "cancel", "invalid miter"] as const)
it(`preserves source and previous output on join conversion ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck(shape(mode === "invalid miter" ? '<a:miter lim="-1"/>' : '<a:bevel/>'));
  const previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel join publication"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}
    });
    if (mode === "invalid miter") {
      assert.equal((await conversion).exitCode, 1);
      assert.ok(diagnostic.includes("Invalid PPTX miter limit"), diagnostic);
    } else await assert.rejects(conversion);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
