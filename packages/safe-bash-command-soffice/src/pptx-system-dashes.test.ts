import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

// Width-relative arrays recorded from LibreOffice WASM 24.8.8.
for (const [preset, lengths] of [
  ["sysDash", [3, 1]],
  ["sysDot", [1, 1]],
  ["sysDashDot", [3, 1, 1, 1]],
  ["sysDashDotDot", [3, 1, 1, 1, 1, 1]]
] as const) for (const filled of [true, false]) for (const width of [2, 6])
it(`retains ${preset} outline with fill=${filled} at width ${width}`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr>
      <a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/>
      ${filled ? '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>' : '<a:noFill/>'}
      <a:ln w="${width * 12700}"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill><a:prstDash val="${preset}"/></a:ln>
      </p:spPr></p:sp></p:spTree></p:cSld></p:sld>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    const paths = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().paths;
    const outlines = paths.filter(path => path.strokeColor);
    assert.equal(outlines.length, 1, "system preset must retain the outline");
    const outline = outlines[0]!;
    assert.deepEqual(outline.strokeColor, {r: 0, g: 0, b: 1});
    assert.equal(outline.strokeWidth, width);
    assert.deepEqual(outline.dashArray, lengths.map(length => Number((length * (width === 2 ? 71 : 212) * 72 / 2540).toFixed(6))));
    assert.deepEqual(outline.segments, [
      {kind: "move", x: 144, y: 396}, {kind: "line", x: 72, y: 396},
      {kind: "line", x: 72, y: 468}, {kind: "line", x: 216, y: 468},
      {kind: "line", x: 216, y: 396}, {kind: "close"}
    ]);
    assert.equal(paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 0 && path.fillColor.b === 0).length, filled ? 1 : 0);
  } finally { await fs.destroy(); }
});
