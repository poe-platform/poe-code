import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

// Left/right bounds at 150% recorded from LibreOffice WASM 24.8.8.0.0.
// At 50%, keep the same foreground edge fixed before the six-point offset.
for (const [alignment, wideBounds, narrowX] of [
  ["l", [77.981,293.924], 78], ["tl", [77.981,293.924], 78], ["bl", [77.981,293.924], 78],
  ["r", [5.981,221.953], 150], ["tr", [5.981,221.953], 150], ["br", [5.981,221.953], 150],
  ["ctr", [41.981,257.924], 114], ["t", [41.981,257.924], 114], ["b", [41.981,257.924], 114],
  [undefined, [41.981,257.924], 114]
] as const) for (const scale of [150000,50000]) for (const blur of [0,2]) {
  it(`anchors ${scale/1000}% ${blur}pt outer shadow at ${alignment ?? "default"}`, async () => {
    const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/pptx-shadow-wide150.pptx", import.meta.url))));
    const path = "ppt/slides/slide1.xml";
    function write(node: XmlElement, parent = ""): string {
      const attributes = node.localName === "outerShdw"
        ? [...node.attributes.filter(a => !["sx","algn","blurRad"].includes(a.name)),
          {name:"sx",value:String(scale)}, {name:"blurRad",value:String(blur*12700)},
          ...(alignment === undefined ? [] : [{name:"algn",value:alignment}])]
        : node.attributes;
      const alpha = parent === "outerShdw" && node.localName === "srgbClr" ? '<a:alpha val="50000"/>' : "";
      return `<${node.name}${attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child,node.localName)).join("")}${alpha}</${node.name}>`;
    }
    entries.set(path, new TextEncoder().encode(write(parseXml(new TextDecoder().decode(entries.get(path))))));
    // Keep the authored shape, without unrelated theme/master processing in every case.
    const input = createStoredZipArchive({
      "ppt/presentation.xml":new TextEncoder().encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
      [path]:entries.get(path)!
    }), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs,"/input.pptx",input);
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command:"soffice",cwd:"/",env:{},fs,signal:new AbortController().signal,
        ...createCommandArguments(["--headless","--convert-to","pdf","--outdir","/output","/input.pptx"]),
        stdin:toByteSource(""),stdout:{async write(){}},stderr:{async write(bytes){stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode,0,stderr);
      assert.deepEqual(await readFuseFile(fs,"/input.pptx"),input);
      const display = PdfDocument.load(await readFuseFile(fs,"/output/input.pdf")).getPage(0).evaluateDisplayList();
      const foreground = display.paths.at(-1)!;
      assert.deepEqual(foreground.fillColor,{r:1,g:0,b:0});
      assert.equal(foreground.fillAlpha,1);
      assert.deepEqual(foreground.segments,[{kind:"rect",x:72,y:396,width:144,height:72}]);
      const bounds = scale === 150000 ? wideBounds : [narrowX,narrowX+72];
      if (!blur) {
        assert.equal(display.paths.length,2);
        const shadow = display.paths[0]!, rect = shadow.segments[0]!;
        assert.deepEqual(shadow.fillColor,{r:0,g:0,b:0});
        assert.equal(shadow.fillAlpha,0.5);
        assert.equal(rect.kind,"rect");
        if (rect.kind !== "rect") return;
        const actual = [rect.x,540-rect.y-rect.height,rect.x+rect.width,540-rect.y];
        const expected = [bounds[0]!,71.972,bounds[1]!,143.943];
        actual.forEach((value,i) => assert.ok(Math.abs(value-expected[i]!)<0.1,`${actual} vs ${expected}`));
      } else {
        assert.equal(display.paths.length,1);
        assert.equal(display.images.length,1);
        const image = display.images[0]!;
        assert.ok(Math.abs(image.matrix[4]-(bounds[0]!-blur))<0.1,`blur left ${image.matrix[4]} vs ${bounds[0]!-blur}`);
        assert.ok(Math.abs(image.matrix[4]+image.matrix[0]-(bounds[1]!+blur))<0.1,"blur right follows the aligned silhouette");
        assert.equal(image.matrix[3],76);
        assert.equal(image.matrix[5],394);
        assert.ok(image.decodedRgba!.some((value,i) => i%4===3 && value>0 && value<128),"blur retains fading edges");
        assert.equal(image.decodedRgba!.reduce((max,value,i) => i%4===3 ? Math.max(max,value) : max,0),128,"blur retains half opacity");
      }
    } finally {await fs.destroy();}
  });
}
