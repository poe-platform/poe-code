import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Colors, width and top-origin bounds recorded from LibreOffice WASM 24.8.8.0.0.
for (const [name, rgb, filled] of [
  ["shape-outline-blue2", [0, 0, 255], true],
  ["shape-outline-unfilled-blue2", [0, 0, 255], false],
  ["outline-next-scheme-accent", [79, 129, 189], true],
  ["outline-next-scheme-custom", [160, 48, 192], true],
  ["outline-gap-unfilled-scheme", [79, 129, 189], false],
  ["outline-gap-scheme-black", [0, 0, 0], true]
] as const) it(`preserves explicit outline paint and contour: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-${name}.pptx`, import.meta.url)));
  const pdf = await convert(input), page = pdf.getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(pdf.pageCount, 1);
  assert.equal(paths.length, 1, "an unfilled outline must remain visible");
  const outline = paths[0]!;
  assert.ok(outline.strokeColor, "scheme colors must retain the stroke");
  for (const [channel, expected] of [["r", rgb[0]], ["g", rgb[1]], ["b", rgb[2]]] as const)
    assert.ok(Math.abs(outline.strokeColor[channel] * 255 - expected) < 0.001);
  assert.ok(Math.abs(outline.strokeWidth! - 2.01256) < 0.02, "matches WASM width within unit rounding");
  assert.deepEqual(outline.fillColor, filled ? {r:1,g:0,b:0} : undefined);
  assert.deepEqual(outline.segments, [{kind:"rect",x:72,y:396,width:144,height:72}]);
  const rect = outline.segments[0]!;
  assert.ok(rect.kind === "rect", "PDF rectangle operator is a closed contour");
  const bounds = [rect.x, page.height - rect.y - rect.height, rect.x + rect.width, page.height - rect.y];
  for (const [i, recorded] of [71.972, 71.972, 215.943, 143.943].entries())
    assert.ok(Math.abs(bounds[i]! - recorded) < 0.06, "matches WASM bounds within coordinate rounding");
});

for (const [mapping, expected] of [["accent1", [160, 48, 192]], ["dk1", [0, 0, 0]], ["accent6", undefined]] as const)
  it(`uses the slide color map for outlines without inventing missing palette colors: ${mapping}`, async () => {
    const shape = (paint: string, text: string) => `<p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/>${paint}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
    const input = createStoredZipArchive({
      "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
      "ppt/_rels/presentation.xml.rels": encode('<Relationships><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/selected.xml"/></Relationships>'),
      "ppt/theme/selected.xml": encode('<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:accent1><a:srgbClr val="A030C0"/></a:accent1></a:clrScheme></a:themeElements></a:theme>'),
      "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${
        shape('<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>', "BELOW") +
        shape('<a:noFill/><a:ln w="25400"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln>', "OUTLINED") +
        shape('<a:solidFill><a:srgbClr val="00FF00"/></a:solidFill>', "LAST")
      }</p:spTree></p:cSld><p:clrMapOvr><a:overrideClrMapping tx1="${mapping}"/></p:clrMapOvr></p:sld>`)
    });
    const pdf = await convert(input), display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.paths.length, expected ? 3 : 2);
    assert.deepEqual(display.paths[0]!.fillColor, {r:1,g:0,b:0});
    assert.deepEqual(display.paths.at(-1)!.fillColor, {r:0,g:1,b:0});
    const outlines = display.paths.filter(path => path.strokeColor);
    assert.equal(outlines.length, expected ? 1 : 0);
    if (expected) {
      const outline = outlines[0]!;
      assert.equal(outline.fillColor, undefined);
      assert.equal(outline.strokeWidth, 2);
      for (const [channel, value] of [["r", expected[0]], ["g", expected[1]], ["b", expected[2]]] as const)
        assert.ok(Math.abs(outline.strokeColor![channel] * 255 - value) < 0.001);
      const kinds = display.operations!.map(operation => operation.kind);
      const paths = kinds.flatMap((kind, index) => kind === "path" ? [index] : []);
      for (let i = 0; i < paths.length; i++)
        assert.ok(kinds.slice(paths[i]! + 1, paths[i + 1]).includes("glyph"), "shape paint precedes its text and the next shape");
    }
    assert.ok(pdf.extractText().includes("OUTLINED"));
  });

for (const mode of ["budget", "cancel"] as const) it(`keeps theme outline output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(readFileSync(new URL("./fixtures/pptx-outline-gap-unfilled-scheme.pptx", import.meta.url)));
  const previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel theme outline conversion"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes:8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
