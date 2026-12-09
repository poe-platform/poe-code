import { Volume } from "memfs";
import { expect, it, onTestFinished } from "vitest";
import { Shell } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";
import * as api from "../../src/sdk.js";
import { nativeStoryFixture } from "../../../safe-bash-docx-engine/tests/fixtures/native-parts.js";
import { textContext } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { assertPackageLinks, readPackage, xmlStructure } from "../../../safe-bash-docx-engine/tests/assertions.js";

for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
 for (const type of ["paragraph", "character", "table"] as const)
 for (const route of ["model", "archive", "sdk", "cli"] as const)
 it(`admits the maximum font size independently of page extent; ${route}; ${type}; ${kind}; strict=${strict}`, async () => {
  const { input } = await nativeStoryFixture("document.DocumentPart", strict, kind, '<w:p><w:r><w:t>Original template</w:t></w:r></w:p>');
  const content: api.DocxContent = { version: 1, blocks: [], styles: [{ name: "Atlas é 日本", type, size: { value: 1638, unit: "pt" }, bold: false, italic: true }] };
  const memory = Volume.fromJSON({ "/input": Buffer.from(input), "/out": "" });
  const sink = { async write(bytes: Uint8Array) { memory.appendFileSync("/out", bytes); } };
  if (route === "model") {
   const doc = await api.Document(input, textContext);
   const style = doc.styles.add_style("Atlas é 日本", api.WD_STYLE_TYPE[type === "paragraph" ? "PARAGRAPH" : type === "character" ? "CHARACTER" : "TABLE"]);
   expect(style).toBeInstanceOf(api.CharacterStyle);
   if (!(style instanceof api.CharacterStyle)) throw new Error("Expected a formatting style.");
   style.font.size = api.Pt(1638); style.font.bold = false; style.font.italic = true;
   expect(style.font.size?.pt).toBe(1638); await doc.save(sink);
  } else if (route === "archive") {
   const archive = await api.createDocumentArchive({ kind, dialect: strict ? "strict" : "transitional", template: input, content }, textContext);
   await api.writeDocumentArchive(archive, sink, { order: "input", compression: "store" }, textContext);
  } else if (route === "sdk") {
   await api.createDocument({ kind, dialect: strict ? "strict" : "transitional", template: input, content }, { output: "-" }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: sink });
  } else {
   const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/input", input);
   const shell = new Shell({ fs }).use(docxCommands({ engine: api.createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
   try {
    const result = await shell.exec(`docx create --kind ${kind} --dialect ${strict ? "strict" : "transitional"} --template /input --content-json '${JSON.stringify(content)}' --output /out --json`);
    expect(result.exitCode, result.stdout + result.stderr).toBe(0); expect(JSON.parse(result.stdout).ok).toBe(true);
    memory.writeFileSync("/out", await readFuseFile(fs, "/out")); expect(await readFuseFile(fs, "/input")).toEqual(input);
   } finally { await shell.dispose(); }
  }
  const output = new Uint8Array(memory.readFileSync("/out") as Buffer), parts = readPackage(output); assertPackageLinks(parts);
  const doc = await api.Document(output, textContext), style = doc.styles.at("Atlas é 日本");
  expect(style).toBeInstanceOf(api.CharacterStyle);
  if (!(style instanceof api.CharacterStyle)) throw new Error("Expected a formatting style.");
  expect(style.type.name).toBe(type.toUpperCase()); expect(style.font.size?.pt).toBe(1638);
  expect(style.font.bold).toBe(false); expect(style.font.italic).toBe(true);
  const styleXml = xmlStructure(parts.get(doc.styles.part.partname.toString().slice(1))!);
  const flatten = (node: ReturnType<typeof xmlStructure>): ReturnType<typeof xmlStructure>[] => [node, ...node.children.flatMap(child => typeof child === "string" ? [] : flatten(child))];
  const w = strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  expect(flatten(styleXml).filter(node => node.name === `{${w}}sz`).map(node => node.attributes[`{${w}}val`])).toEqual(["3276"]);
  expect(parts.get("_rels/.rels")).toEqual(readPackage(input).get("_rels/.rels"));
  expect(new Uint8Array(memory.readFileSync("/input") as Buffer)).toEqual(input);
 });

const fontBoundaries = [
 { emu: 3174, halfPoints: null }, { emu: 3175, halfPoints: 1 },
 { emu: 20116800, halfPoints: 3168 }, { emu: 20119975, halfPoints: 3169 },
 { emu: 20802600, halfPoints: 3276 }, { emu: 20805774, halfPoints: 3276 },
 { emu: 20805775, halfPoints: null }, { emu: 0, halfPoints: null },
 { emu: -0.001, halfPoints: null }
] as const;
for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
 for (const type of ["paragraph", "character", "table"] as const)
 for (const { emu, halfPoints } of fontBoundaries)
 it(`keeps font conversion boundaries distinct from page limits; ${emu} EMUs; ${type}; ${kind}; strict=${strict}`, async () => {
  const options: api.DocumentCreateOptions = { kind, dialect: strict ? "strict" : "transitional", content: { version: 1, blocks: [], styles: [{ name: "Boundary", type, size: { value: emu, unit: "emu" } }] } };
  if (halfPoints === null) {
   await expect(api.createDocumentArchive(options, textContext)).rejects.toMatchObject({ code: "usage" });
   return;
  }
  const archive = await api.createDocumentArchive(options, textContext), memory = Volume.fromJSON({ "/out": "" });
  await api.writeDocumentArchive(archive, { async write(bytes) { memory.appendFileSync("/out", bytes); } }, { order: "input", compression: "store" }, textContext);
  const output = new Uint8Array(memory.readFileSync("/out") as Buffer); assertPackageLinks(readPackage(output));
  const style = (await api.Document(output, textContext)).styles.at("Boundary");
  expect(style).toBeInstanceOf(api.CharacterStyle);
  if (!(style instanceof api.CharacterStyle)) throw new Error("Expected a formatting style.");
  expect(style.font.size?.pt).toBe(halfPoints / 2);
 });

for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
 it(`retains the page extent ceiling after separating font conversion; ${kind}; strict=${strict}`, async () => {
  const options: api.DocumentCreateOptions = { kind, dialect: strict ? "strict" : "transitional", content: { version: 1, blocks: [], page: { width: { value: 22, unit: "in" } } } };
  await expect(api.createDocumentArchive(options, textContext)).resolves.toMatchObject({ kind });
  await expect(api.createDocumentArchive({ ...options, content: { ...options.content!, page: { width: { value: 22.001, unit: "in" } } } }, textContext)).rejects.toMatchObject({ code: "usage" });
 });

it("accepts Normal and Title style declarations in create --content-json and string lengths in --column-widths-json", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const shell = new Shell({ fs }).use(docxCommands({ engine: api.createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
  try {
    const createRes = await shell.exec(`docx create --output /report.docx --content-json '{"version":1,"styles":[{"name":"Normal","type":"paragraph","font":"Arial","size":{"value":11,"unit":"pt"}},{"name":"Title","type":"paragraph","font":"Arial","size":"26pt","bold":true},{"name":"Heading1","type":"paragraph","font":"Arial","size":{"value":14,"unit":"pt"},"bold":true}],"blocks":[{"kind":"paragraph","text":"Q1 Regional Sales","style":"Title"},{"kind":"paragraph","text":"Regional results","style":"Heading1"},{"kind":"table","headerRows":1,"repeatHeader":true,"width":{"value":2.6,"unit":"in"},"columnWidths":[{"value":1.6,"unit":"in"},{"value":1.0,"unit":"in"}],"cellMargin":{"top":{"value":5,"unit":"pt"},"bottom":{"value":5,"unit":"pt"},"left":{"value":5,"unit":"pt"},"right":{"value":5,"unit":"pt"}},"rows":[[{"blocks":[{"kind":"paragraph","text":"Region"}]},{"blocks":[{"kind":"paragraph","text":"Units"}]}]]}]}'`);
    expect(createRes.exitCode, createRes.stderr).toBe(0);
    const titleRes = await shell.exec(`docx paragraphs add /report.docx --level 0 --text "Q1 Regional Sales Executive Summary" --in-place`);
    expect(titleRes.exitCode, titleRes.stderr).toBe(0);
    const tableRes = await shell.exec(`docx tables add /report.docx --rows 2 --cols 2 --column-widths-json '["1.6in","1.0in"]' --cell-margin 6pt --repeat-header true --content-json '{"version":1,"blocks":[{"kind":"table","rows":[[{"blocks":[{"kind":"paragraph","text":"Region"}]},{"blocks":[{"kind":"paragraph","text":"Units"}]}],[{"blocks":[{"kind":"paragraph","text":"North"}]},{"blocks":[{"kind":"paragraph","text":"120"}]}]]}]}' --in-place`);
    expect(tableRes.exitCode, tableRes.stderr).toBe(0);
  } finally {
    await shell.dispose();
  }
});
