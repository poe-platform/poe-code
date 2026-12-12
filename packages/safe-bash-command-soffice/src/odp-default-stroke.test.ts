import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
// Recorded LibreOffice WASM 24.8.8.0.0 (@matbee/libreoffice-converter 2.7.2):
// omitted/empty graphic styles use RGB 52,101,164 and a zero-width outline.
// All four objects occupy [72,72,216,144] in top-down page coordinates.
for (const object of ["rect", "ellipse", "frame", "notes-frame"]) for (const style of [
  {name: "omitted", color: [52, 101, 164], width: 0},
  {name: "empty", color: [52, 101, 164], width: 0, properties: ""},
  {name: "none", properties: 'draw:stroke="none"'},
  {name: "explicit", color: [255, 0, 0], width: 3, properties: 'draw:stroke="solid" svg:stroke-color="#ff0000" svg:stroke-width="3pt"'},
  {name: "document", color: [0, 128, 0], width: 2, defaults: 'svg:stroke-color="#008000" svg:stroke-width="2pt"', properties: ""},
  {name: "document-none", defaults: 'draw:stroke="none"', properties: ""},
  {name: "parent", color: [255, 0, 0], width: 2, defaults: 'draw:stroke="none" svg:stroke-color="#008000" svg:stroke-width="2pt"', parent: 'draw:stroke="solid" svg:stroke-color="#ff0000"', properties: ""},
  {name: "child-none", defaults: 'draw:stroke="solid"', parent: 'svg:stroke-color="#ff0000"', properties: 'draw:stroke="none"'}
]) it(`resolves the ${style.name} graphic outline on an ODP ${object}`, async () => {
  const named = style.properties === undefined ? "" : 'draw:style-name="Child"';
  const shape = `<draw:${object === "notes-frame" ? "frame" : object} ${named} svg:x="72pt" svg:y="72pt" svg:width="144pt" svg:height="72pt">${object.endsWith("frame") ? '<draw:text-box><text:p>MARKER</text:p></draw:text-box>' : ""}</draw:${object === "notes-frame" ? "frame" : object}>`;
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles>${style.defaults === undefined ? "" : `<style:default-style style:family="graphic"><style:graphic-properties ${style.defaults}/></style:default-style>`}${style.parent === undefined ? "" : `<style:style style:name="Parent" style:family="graphic"><style:graphic-properties ${style.parent}/></style:style>`}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text" xmlns:presentation="presentation"><office:automatic-styles>${style.properties === undefined ? "" : `<style:style style:name="Child" style:family="graphic" ${style.parent === undefined ? "" : 'style:parent-style-name="Parent"'}><style:graphic-properties ${style.properties}/></style:style>`}</office:automatic-styles><office:body><office:presentation><draw:page>${object === "notes-frame" ? `<presentation:notes>${shape}</presentation:notes>` : shape}</draw:page></office:presentation></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const filter = object === "notes-frame" ? 'pdf:impress_pdf_Export:{"ExportNotesPages":{"type":"boolean","value":"true"},"ExportOnlyNotesPages":{"type":"boolean","value":"true"}}' : "pdf";
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", filter, "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.getPageCount(), 1);
    if (object.endsWith("frame")) assert.equal(pdf.extractText().trim(), "MARKER");
    const paths = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.strokeColor);
    assert.equal(paths.length, style.color ? 1 : 0);
    if (!style.color) return;
    const path = paths[0]!, color = path.strokeColor!;
    assert.deepEqual([color.r, color.g, color.b].map(value => Math.round(value * 255)), style.color);
    assert.equal(path.strokeWidth, style.width);
    assert.deepEqual(path.dashArray ?? [], []);
    const height = pdf.extractPages()[0]!.height;
    if (object === "ellipse") {
      assert.equal(path.segments.filter(segment => segment.kind === "cubic").length, 4);
      const points = path.segments.flatMap(segment => segment.kind === "move" || segment.kind === "cubic" ? [[segment.x, height - segment.y]] : []);
      assert.deepEqual(points, [[144, 144], [72, 108], [144, 72], [216, 108], [144, 144]]);
    } else {
      assert.deepEqual(path.segments, [{kind: "rect", x: 72, y: height - 144, width: 144, height: 72}]);
    }
  } finally { await fs.destroy(); }
});
