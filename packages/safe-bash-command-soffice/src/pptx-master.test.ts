import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const namespaces = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const encode = (text: string) => new TextEncoder().encode(text);
function shape(text: string, properties = "", placeholder = false) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text" ${properties}/><p:cNvSpPr/><p:nvPr>${placeholder ? '<p:ph type="body"/>' : ""}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="2743200"/><a:ext cx="4572000" cy="914400"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
}
function part(tag: string, shapes: string, attributes = "") {
  return encode(`<p:${tag} ${namespaces} ${attributes}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:${tag}>`);
}
function rel(type: string, target: string) {
  return encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="inherited" Type="${relationships}${type}" Target="${target}"/></Relationships>`);
}
function deck(slideAttributes = "", layoutAttributes = "", master = shape("MASTER marker"), layout = shape("LAYOUT marker"), slide = shape("SLIDE marker")) {
  return createStoredZipArchive({
    "ppt/slides/slide1.xml": part("sld", slide, slideAttributes),
    "ppt/slides/_rels/slide1.xml.rels": rel("slideLayout", "../custom/layout.xml"),
    "ppt/custom/layout.xml": part("sldLayout", layout, layoutAttributes),
    "ppt/custom/_rels/layout.xml.rels": rel("slideMaster", "../masters/selected.xml"),
    "ppt/masters/selected.xml": part("sldMaster", master),
    "ppt/slideMasters/slideMaster1.xml": part("sldMaster", shape("UNRELATED master"))
  });
}
async function convert(input: Uint8Array, succeeds = true) {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
  let stderr = "";
  const result = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.pptx"]),
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  assert.equal(result.exitCode, succeeds ? 0 : 1, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  const output = await readFuseFile(fs, "/input.pdf");
  if (!succeeds) { assert.deepEqual(output, previous); return undefined; }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.extractText();
}
function markers(text: string | undefined, expected: string[]) {
  assert.ok(text);
  for (const marker of expected) assert.equal(text.split(marker).length - 1, 1, text);
  for (const marker of ["MASTER marker", "LAYOUT marker", "SLIDE marker", "UNRELATED master", "HIDDEN marker", "PROMPT marker"]) {
    if (!expected.includes(marker)) assert.ok(!text.includes(marker), text);
  }
}

it("includes the attached visible slide-master text exactly once without placeholder prompts", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/presentation-master.pptx", import.meta.url)));
  const text = await convert(input);
  markers(text, ["SLIDE marker", "MASTER marker"]);
  assert.ok(!text!.includes("Click to edit"));
  assert.ok(!text!.includes("1/27/13"));
});

it("follows the selected slide/layout/master relationships once, ignoring unrelated masters", async () => {
  markers(await convert(deck()), ["SLIDE marker", "LAYOUT marker", "MASTER marker"]);
});

for (const value of ["0", "false"]) {
  it(`hides inherited background shapes when the slide has showMasterSp=${value}`, async () => {
    markers(await convert(deck(`showMasterSp="${value}"`)), ["SLIDE marker"]);
  });
  it(`hides master shapes but retains layout content when the layout has showMasterSp=${value}`, async () => {
    markers(await convert(deck("", `showMasterSp="${value}"`)), ["SLIDE marker", "LAYOUT marker"]);
  });
}
for (const value of ["1", "true"]) it(`retains inherited shapes when showMasterSp=${value}`, async () => {
  markers(await convert(deck(`showMasterSp="${value}"`, `showMasterSp="${value}"`)), ["SLIDE marker", "LAYOUT marker", "MASTER marker"]);
});

it("omits hidden shapes and placeholder prompts without hiding visible slide placeholders", async () => {
  const hidden = shape("HIDDEN marker", 'hidden="true"') + shape("HIDDEN marker", 'hidden="1"');
  const prompt = shape("PROMPT marker", "", true);
  markers(await convert(deck("", "", shape("MASTER marker", 'hidden="false"') + hidden + prompt,
    shape("LAYOUT marker", 'hidden="0"') + hidden + prompt, shape("SLIDE marker", "", true) + hidden)),
  ["SLIDE marker", "LAYOUT marker", "MASTER marker"]);
});

it("keeps plain slides unchanged when no layout relationship exists", async () => {
  markers(await convert(createStoredZipArchive({"ppt/slides/slide1.xml": part("sld", shape("SLIDE marker"))})), ["SLIDE marker"]);
});

it("does not follow external or unrelated relationship types", async () => {
  for (const attributes of [`Type="${relationships}notesSlide"`, `Type="${relationships}slideLayout" TargetMode="External"`]) {
    const input = createStoredZipArchive({
      "ppt/slides/slide1.xml": part("sld", shape("SLIDE marker")),
      "ppt/slides/_rels/slide1.xml.rels": encode(`<Relationships><Relationship Id="unrelated" ${attributes} Target="../custom/layout.xml"/></Relationships>`),
      "ppt/custom/layout.xml": part("sldLayout", shape("HIDDEN marker"))
    });
    markers(await convert(input), ["SLIDE marker"]);
  }
});

it("preserves existing output when a referenced layout is missing", async () => {
  await convert(createStoredZipArchive({
    "ppt/slides/slide1.xml": part("sld", shape("SLIDE marker")),
    "ppt/slides/_rels/slide1.xml.rels": rel("slideLayout", "../custom/missing.xml")
  }), false);
});

it("omits hidden master groups including nested groups, retaining following visible shapes", async () => {
  const group = (content: string, hidden: string) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="3" name="Group" hidden="${hidden}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${content}</p:grpSp>`;
  const master = group(shape("HIDDEN marker") + group(shape("HIDDEN marker"), "false"), "true")
    + group(group(shape("MASTER marker"), "false"), "0");
  markers(await convert(deck("", "", master)), ["SLIDE marker", "LAYOUT marker", "MASTER marker"]);
});
