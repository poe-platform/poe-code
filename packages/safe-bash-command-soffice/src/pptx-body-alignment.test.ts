import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const run = (text: string, size?: number) => `<a:r>${size === undefined ? "" : `<a:rPr sz="${size * 100}"/>`}<a:t>${text}</a:t></a:r>`;
function deck(paragraphs: string, width = 400, body = '<a:bodyPr lIns="0" tIns="0" rIns="0"/>', positioned = true) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode('<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp>'
      + (positioned ? `<p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="${width * 12700}" cy="3657600"/></a:xfrm></p:spPr>` : "")
      + `<p:txBody>${body}${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
function label(glyphs: readonly PdfPlacedGlyph[], text: string) {
  const offset = glyphs.map(glyph => glyph.unicode).join("").indexOf(text);
  assert.ok(offset >= 0, `missing ${text}`);
  return glyphs.slice(offset, offset + text.length);
}
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.001, `${actual} should be ${expected}`);
}

for (const [name, x] of [["left", 71.97], ["center", 157.95], ["right", 243.95]] as const)
  it(`matches the supplied ${name} body alignment origin`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/pptx-body-align-${name}.pptx`, import.meta.url)));
    const glyphs = label(await convert(input), "Placed marker");
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - x) < 0.3, `${glyphs[0]!.matrix[4]} should be ${x}`);
  });

for (const [alignment, factor] of [["l", 0], ["ctr", 0.5], ["r", 1]] as const)
  it(`aligns each wrapped line and paragraph ${alignment} inside both insets`, async () => {
    const glyphs = await convert(deck(`<a:p><a:pPr algn="${alignment}"/>${run("Wide words wrap into different lines", 18)}</a:p><a:p><a:pPr algn="${alignment}"/>${run("End", 18)}</a:p>`, 150,
      '<a:bodyPr lIns="127000" rIns="254000" tIns="0"/>'));
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    assert.ok(baselines.length > 2);
    for (const baseline of baselines) {
      const line = glyphs.filter(g => g.baselineY === baseline), first = line[0]!, last = line.at(-1)!;
      const width = last.matrix[4] + last.advanceWidth - first.matrix[4];
      near(first.matrix[4], 82 + (120 - width) * factor);
    }
  });

for (const source of ["shape", "layout", "master", "presentation"]) it(`inherits body alignment from ${source} and permits paragraph override`, async () => {
  const entries = readZipArchiveEntries(deck(`<a:p>${run("Inherited", 18)}</a:p><a:p><a:pPr algn="l"/>${run("Override", 18)}</a:p>`));
  const style = '<a:lstStyle><a:lvl1pPr algn="r"/></a:lstStyle>';
  const ph = '<p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>';
  const slide = new TextDecoder().decode(entries.get("ppt/slides/slide1.xml"));
  entries.set("ppt/slides/slide1.xml", encode(slide.replace('<p:sp>', '<p:sp>' + ph).replace('<p:txBody>', '<p:txBody>' + (source === "shape" ? style : ""))));
  entries.set("ppt/slides/_rels/slide1.xml.rels", encode('<Relationship Id="l" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/layout.xml"/>'));
  entries.set("ppt/slideLayouts/layout.xml", encode(`<p:sldLayout><p:sp>${ph}<p:txBody>${source === "layout" ? style : ""}</p:txBody></p:sp></p:sldLayout>`));
  entries.set("ppt/slideLayouts/_rels/layout.xml.rels", encode('<Relationship Id="m" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/master.xml"/>'));
  entries.set("ppt/slideMasters/master.xml", encode(`<p:sldMaster><p:txStyles><p:bodyStyle>${source === "master" ? '<a:lvl1pPr algn="r"/>' : ""}</p:bodyStyle></p:txStyles></p:sldMaster>`));
  if (source === "presentation") entries.set("ppt/presentation.xml", encode('<p:presentation><p:defaultTextStyle><a:defPPr algn="r"/></p:defaultTextStyle></p:presentation>'));
  const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  const inherited = label(glyphs, "Inherited"), last = inherited.at(-1)!;
  near(last.matrix[4] + last.advanceWidth, 472);
  near(label(glyphs, "Override")[0]!.matrix[4], 72);
});
