import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}

// Recorded LibreOffice WASM 2.7.2: numeric labels inherit Courier New only
// when all item runs use it. Explicit Arial levels and bullet fonts override it.
const families = [["Courier New", "Courier New"], ["Courier New", "Arial"], ["Arial", "Courier New"], ["Arial", "Arial"], ["Times New Roman", "Times New Roman"]];
function document(format: string, setting?: string, cell = false) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraphs = families.map((runs, index) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${runs.map((family, run) => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr><w:t>${run ? "Last" : "First"}${index + 1}</w:t></w:r>`).join("")}</w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${cell ? `<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>${paragraphs}</w:tc></w:tr></w:tbl>` : paragraphs}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="27"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${format === "bullet" ? "•" : "%1."}"/><w:rPr>${setting === undefined && format !== "bullet" ? "" : `<w:rFonts w:ascii="${setting ?? "Arial"}" w:hAnsi="${setting ?? "Arial"}"/>`}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`)
  });
}

function verify(output: Uint8Array, format: string, setting?: string) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const level = content.find(node => node.localName === `list-level-style-${format === "bullet" ? "bullet" : "number"}`)!;
  assert.ok(level);
  const named = styles.find(node => node.localName === "styles")!.children;
  const marker = named.find(node => attr(node, "name") === attr(level, "style-name"))!;
  assert.equal(attr(marker, "family"), "text");
  assert.equal(attr(marker.children[0]!, "font-family"), setting ?? (format === "bullet" ? "Arial" : undefined));
  assert.equal(content.filter(node => node.localName === "list").length, 1, "neighboring item fonts share an editable list");
  assert.equal(content.filter(node => node.localName === "list-item").length, families.length);
  if (format !== "bullet") assert.equal(attr(level, "start-value"), "27");
  const paragraphs = content.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(text), families.map((_, index) => `First${index + 1}Last${index + 1}`));
  for (const [index, paragraph] of paragraphs.entries()) {
    const spans = [...elements(paragraph)].filter(node => node.localName === "span");
    const actual = spans.flatMap(span => {
      const properties = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!.children[0]!;
      return Array.from(text(span), () => attr(properties, "font-family"));
    });
    assert.deepEqual(actual, families[index]!.flatMap((family, run) => Array.from(`${run ? "Last" : "First"}${index + 1}`, () => family)), "body run fonts remain independent of the label");
  }
}

for (const cell of [false, true]) for (const format of ["decimal", "bullet"]) for (const setting of [undefined, "Arial", "Courier New"]) it(`retains ${format} label font ${String(setting)} in ${cell ? "cell" : "body"} lists`, async () => {
  const input = document(format, setting, cell), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, format, setting);
  assert.deepEqual(input, original);
});

for (const route of ["file", "command"] as const) for (const format of ["decimal", "bullet"]) it(`keeps inherited ${format} label font through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(format), original = input.slice();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    verify(await readFuseFile(fs, "/source.odt"), format);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
