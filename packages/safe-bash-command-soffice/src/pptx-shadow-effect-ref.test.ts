import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

for (const [name, slot, expected] of [
  ["hard", undefined, {r:0,g:0,b:0}],
  ["no-ref", undefined, undefined],
  ["direct-blue", undefined, {r:0,g:0,b:1}],
  ["hard", 1, undefined],
  ["hard", 2, {r:0,g:1,b:0}],
  ["hard", 3, undefined],
  ["direct-blue", 2, {r:0,g:0,b:1}]
] as const) it(`resolves effectRef for ${name}, alternate theme slot ${slot}`, async () => {
  let input: Uint8Array = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-shadow-theme-${name}.pptx`, import.meta.url)));
  if (slot !== undefined) {
    const entries = readZipArchiveEntries(input), encode = (text: string) => new TextEncoder().encode(text);
    const edit = (path: string, change: (node: XmlElement) => XmlElement) => {
      function write(node: XmlElement): string {
        node = change(node);
        return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(write).join("")}</${node.name}>`;
      }
      entries.set(path, encode(write(parseXml(new TextDecoder().decode(entries.get(path))))));
    };
    // Keep theme1 as a decoy; only the selected master's relationship uses this theme.
    edit("ppt/slideMasters/_rels/slideMaster1.xml.rels", node => {
      if (node.attributes.some(a => a.name === "Type" && a.value.endsWith("/theme")))
        return {...node, attributes:node.attributes.map(a => a.name === "Target" ? {...a, value:"../theme/selected-effects.xml"} : a)};
      return node;
    });
    edit("ppt/slides/slide1.xml", node => {
      return node.localName === "effectRef"
        ? {...node, attributes:node.attributes.map(a => a.name === "idx" ? {...a, value:String(slot)} : a)} : node;
    });
    entries.set("ppt/theme/selected-effects.xml", encode('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fmtScheme name="Selected"><a:effectStyleLst><a:effectStyle/><a:effectStyle><a:effectLst><a:outerShdw dist="76200" dir="0" rotWithShape="0"><a:srgbClr val="00FF00"/></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst></a:fmtScheme></a:themeElements></a:theme>'));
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
      // Recorded LibreOffice WASM: the same silhouette six points right, behind red.
      assert.deepEqual(paths[0]!.fillColor, expected);
      assert.deepEqual(paths[0]!.segments, [{kind:"rect",x:78,y:396,width:144,height:72}]);
    }
  } finally { await fs.destroy(); }
});

for (const mode of ["budget", "cancel"] as const) it(`keeps theme shadow output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(readFileSync(new URL("./fixtures/pptx-shadow-theme-hard.pptx", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel theme shadow"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to","pdf","/input.pptx"], {
      filesystem:fs, signal:controller.signal, limits:mode === "budget" ? {maxOutputBytes:8} : {},
      stdout:{async write(){}}, stderr:{async write(){}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
  } finally { await backing.destroy(); }
});
