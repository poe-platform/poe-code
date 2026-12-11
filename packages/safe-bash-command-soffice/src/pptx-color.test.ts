import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (s: string) => new TextEncoder().encode(s);
const fill = (rgb: string) => `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>`;
const run = (text: string, properties = "") => `<a:r><a:rPr>${properties}</a:rPr><a:t>${text}</a:t></a:r>`;
function deck(colored: boolean, wrap = "none", bullet = "") {
  return createStoredZipArchive({"ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="2540000" cy="2540000"/></a:xfrm>${fill("FFFF00")}</p:spPr><p:txBody><a:bodyPr wrap="${wrap}"/><a:p><a:pPr>${bullet}</a:pPr>${run("PLAIN ")}${run("RED", colored ? fill("FF0000") : "")}${run("BLUE", colored ? fill("0000FF") : "")}${run(" AFTER")}</a:p><a:p><a:pPr>${bullet}<a:defRPr>${colored ? fill("00FF00") : ""}</a:defRPr></a:pPr>${run("DEFAULT ")}${run("OVERRIDE", colored ? fill("FF0000") : "")}${run(" END")}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)});
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let error = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.pptx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {error += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, error);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
  } finally {await fs.destroy();}
}
it("preserves explicit red text in the supplied presentation", async () => {
  const page = await convert(new Uint8Array(readFileSync(new URL("./fixtures/presentation-color.pptx", import.meta.url))));
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.ok(glyphs.length);
  for (const glyph of glyphs) assert.deepEqual(glyph.color, {r: 1, g: 0, b: 0});
});
for (const bullet of ["", '<a:buChar char="•"/>', '<a:buAutoNum type="arabicPeriod"/>'])
for (const wrap of ["none", "square"]) it(`preserves adjacent run colors and paragraph defaults without moving text (${wrap}, ${bullet})`, async () => {
  const glyphs = (await convert(deck(true, wrap, bullet))).evaluateDisplayList().glyphs;
  const control = (await convert(deck(false, wrap, bullet))).evaluateDisplayList().glyphs;
  for (const glyph of control) assert.deepEqual(glyph.color, {r:0,g:0,b:0});
  assert.deepEqual(glyphs.map(g => [g.unicode, g.matrix, g.fontSize]), control.map(g => [g.unicode, g.matrix, g.fontSize]));
  const text = glyphs.map(g => g.unicode).join("");
  for (const [label, components] of [["RED", [1,0,0]], ["BLUE", [0,0,1]], ["DEFAULT", [0,1,0]], ["OVERRIDE", [1,0,0]], ["END", [0,1,0]]] as const) {
    const start = text.indexOf(label); assert.ok(start >= 0, text);
    for (const glyph of glyphs.slice(start,start+label.length)) assert.deepEqual(glyph.color, {r:components[0],g:components[1],b:components[2]});
  }
  for (const label of ["PLAIN", "AFTER"]) {
    const start = text.indexOf(label); assert.ok(start >= 0);
    assert.deepEqual(glyphs[start]!.color, control[start]!.color);
  }
});

it("keeps explicit RGB above theme defaults without coloring adjacent theme runs", async () => {
  const input = (rgb: string) => createStoredZipArchive({
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:pPr><a:defRPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:defRPr></a:pPr>${run("THEME ")}${run("RGB", rgb)}${run(" NEXT")}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`),
    "ppt/theme/theme1.xml": encode('<a:theme xmlns:a="a"><a:themeElements><a:clrScheme name="test"><a:accent1><a:srgbClr val="00FF00"/></a:accent1></a:clrScheme></a:themeElements></a:theme>')
  });
  const colored=(await convert(input(fill("FF0000")))).evaluateDisplayList().glyphs;
  const control=(await convert(input(""))).evaluateDisplayList().glyphs;
  for(let index=0;index<colored.length;index++) {
    assert.deepEqual(colored[index]!.matrix,control[index]!.matrix);
    assert.deepEqual(colored[index]!.color,index>=6&&index<9?{r:1,g:0,b:0}:control[index]!.color);
  }
});
for (const mode of ["budget", "cancel", "invalid"] as const) it(`preserves colored source and existing output on ${mode}`, async () => {
  const backing=createMemoryFuseFileSystem(),controller=new AbortController();
  const input=mode==="invalid"?createStoredZipArchive({"ppt/slides/slide1.xml":encode(`<p:sld><p:sp><a:p>${run("invalid",fill("X".repeat(100)))}</a:p></p:sp></p:sld>`)}):deck(true);
  const previous=encode("previous PDF");
  const fs={...backing,async publish(...args:Parameters<NonNullable<typeof backing.publish>>) {
    if(mode==="cancel")controller.abort(new Error("cancel colored slide"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs,"/input.pptx",input);await writeFuseFile(fs,"/input.pdf",previous);
    const convert=()=>runSofficeFileCli(["--convert-to","pdf","/input.pptx"],{filesystem:fs,signal:controller.signal,
      limits:mode==="budget"?{maxOutputBytes:8}:{},stdout:{async write(){}},stderr:{async write(){}}});
    if(mode==="invalid")assert.equal((await convert()).exitCode,1);else await assert.rejects(convert());
    assert.deepEqual(await readFuseFile(fs,"/input.pptx"),input);
    assert.deepEqual(await readFuseFile(fs,"/input.pdf"),previous);
  } finally {await backing.destroy();}
});
