import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

for (const [name, changedTheme, expected] of [
  ["black-right6", false, {r:0,g:0,b:0}],
  ["scheme-black", false, {r:0,g:0,b:0}],
  ["scheme-accent", false, {r:0.309804,g:0.505882,b:0.741176}],
  ["scheme-accent", true, {r:0,g:1,b:0}],
  ["none", false, undefined]
] as const) it(`preserves shadow geometry and foreground for ${name}, changed theme ${changedTheme}`, async () => {
  let input: Uint8Array = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-shadow-${name}.pptx`, import.meta.url)));
  if (changedTheme) {
    const entries = readZipArchiveEntries(input), path = "ppt/theme/theme1.xml";
    function write(node: XmlElement, parent = ""): string {
      return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(parent === "accent1" && a.name === "val" ? "00FF00" : a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName)).join("")}</${node.name}>`;
    }
    entries.set(path, new TextEncoder().encode(write(parseXml(new TextDecoder().decode(entries.get(path))))));
    input = createStoredZipArchive(Object.fromEntries(entries));
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command:"soffice", cwd:"/", env:{}, fs, signal:new AbortController().signal,
      ...createCommandArguments(["--headless","--convert-to","pdf","--outdir","/output","/input.pptx"]),
      stdin:toByteSource(""), stdout:{async write(){}},
      stderr:{async write(bytes){stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    const paths = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
    assert.equal(paths.length, expected ? 2 : 1);
    const foreground = paths.at(-1)!;
    assert.deepEqual(foreground.fillColor, {r:1,g:0,b:0});
    assert.deepEqual(foreground.segments, [{kind:"rect",x:72,y:396,width:144,height:72}]);
    if (expected) {
      // Recorded LibreOffice WASM result: same rectangle translated six points right.
      assert.deepEqual(paths[0]!.fillColor, expected);
      assert.deepEqual(paths[0]!.segments, [{kind:"rect",x:78,y:396,width:144,height:72}]);
    }
  } finally { await fs.destroy(); }
});
