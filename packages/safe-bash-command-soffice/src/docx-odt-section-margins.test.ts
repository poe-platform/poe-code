import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...content, ...elements(parseXml(decode(parts.get("styles.xml"))))];
  for (const node of styles) for (const attribute of ["style-name", "master-page-name", "page-layout-name"]) {
    const name = attr(node, attribute);
    if (name) assert.ok(styles.some(style => attr(style, "name") === name), name);
  }
  for (const node of elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))) {
    const path = attr(node, "full-path");
    if (path && path !== "/") assert.ok(parts.has(path), path);
  }
  let layout: XmlElement;
  const body = content.find(node => node.localName === "body")!.children[0]!;
  const blocks = body.children.map(node => {
    const style = styles.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!;
    const masterName = attr(style, "master-page-name");
    if (masterName) {
      const master = styles.find(node => node.localName === "master-page" && attr(node, "name") === masterName)!;
      layout = styles.find(node => node.localName === "page-layout" && attr(node, "name") === attr(master, "page-layout-name"))!;
    }
    assert.ok(layout, "body starts with an applicable page layout");
    const properties = layout.children.find(node => node.localName === "page-layout-properties")!;
    return {text: text(node), margins: ["top", "bottom", "left", "right"].map(side => attr(properties, `margin-${side}`)),
      dimensions: [attr(properties, "page-width"), attr(properties, "page-height")], orientation: attr(properties, "print-orientation"),
      master: masterName, page: style.children.some(properties => attr(properties, "break-before") === "page"), layout};
  });
  return {blocks, masters: styles.filter(node => node.localName === "master-page")};
}
async function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  return inspect(files.get("/source.odt")!);
}
const paragraph = (label: string, properties = "", end = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${label}</w:t>${end}</w:r></w:p>`;
const section = (margins = "", size = 'w:w="12240" w:h="15840"') => `<w:sectPr><w:type w:val="nextPage"/><w:pgSz ${size}/>${margins ? `<w:pgMar ${margins}/>` : ""}</w:sectPr>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

// Recorded LibreOffice WASM 2.7.2 rereads put the first glyph at x90.1pt
// on page one and x144.1pt on the changed-margin page two. The landscape
// case changes only page two to 792x612; equal and single controls stay 612x792.
for (const [name, lefts, lastSize, masters] of [
  ["docx-odt-section-margins", ["90pt", "144pt"], ["612pt", "792pt"], 2],
  ["docx-odt-section-landscape", ["90pt", "90pt"], ["792pt", "612pt"], 2],
  ["docx-odt-page-break/section-equal", ["90pt", "90pt"], ["612pt", "792pt"], 2],
  ["docx-odt-page-break/section-single", ["90pt", "90pt", "90pt"], ["612pt", "792pt"], 1]
] as const) it(`retains supplied section layouts (${name})`, async () => {
  const result = await convert(fixture(name));
  const single = name.endsWith("single");
  assert.deepEqual(result.blocks.map(block => block.text), single ? ["First section", "", "Second section"] : ["First section", "Second section"]);
  assert.deepEqual(result.blocks.map(block => block.margins[2]), lefts);
  assert.deepEqual(result.blocks.map(block => block.dimensions), single ? [["612pt", "792pt"], ["612pt", "792pt"], lastSize] : [["612pt", "792pt"], lastSize]);
  assert.deepEqual(result.blocks.map(block => block.orientation), single ? ["portrait", "portrait", "portrait"] : ["portrait", name.endsWith("landscape") ? "landscape" : "portrait"]);
  assert.deepEqual(result.blocks.map(block => block.page), single ? [false, false, false] : [false, false]);
  assert.deepEqual(result.blocks.map(block => block.master !== undefined), single ? [true, false, false] : [true, true]);
  assert.equal(result.masters.length, masters);
});

it("switches dimensions independently and returns to portrait without restarting ordinary paragraphs", async () => {
  const input = document(paragraph("Portrait", section()) + paragraph("Wide", section("", 'w:w="15840" w:h="15840"')) +
    paragraph("Landscape") + paragraph("Same page", section("", 'w:w="15840" w:h="12240" w:orient="landscape"')) + paragraph("Portrait again") + section());
  const {blocks, masters} = await convert(input);
  assert.deepEqual(blocks.map(block => block.text), ["Portrait", "Wide", "Landscape", "Same page", "Portrait again"]);
  assert.deepEqual(blocks.map(block => block.dimensions), [["612pt", "792pt"], ["792pt", "792pt"], ["792pt", "612pt"], ["792pt", "612pt"], ["612pt", "792pt"]]);
  assert.deepEqual(blocks.map(block => block.orientation), ["portrait", "portrait", "landscape", "landscape", "portrait"]);
  assert.deepEqual(blocks.map(block => block.page), [false, false, false, false, false]);
  assert.deepEqual(blocks.map(block => block.master !== undefined), [true, true, true, false, true]);
  assert.equal(blocks[3]!.master, undefined);
  assert.equal(masters.length, 4);
});

it("retains an orientation-only transition and carries dimensions past a break marker onto a table", async () => {
  const input = document(paragraph("Portrait", section("", 'w:w="14400" w:h="14400"')) +
    paragraph("Landscape", section("", 'w:w="14400" w:h="14400" w:orient="landscape"'), '<w:br w:type="page"/>') +
    '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>' + paragraph("Cell") + '</w:tc></w:tr></w:tbl>' + section("", 'w:w="15840" w:h="12240" w:orient="landscape"'));
  const {blocks, masters} = await convert(input);
  assert.deepEqual(blocks.map(block => block.text), ["Portrait", "Landscape", "Cell"]);
  assert.deepEqual(blocks.map(block => block.dimensions), [["720pt", "720pt"], ["720pt", "720pt"], ["792pt", "612pt"]]);
  assert.deepEqual(blocks.map(block => block.orientation), ["portrait", "landscape", "landscape"]);
  assert.deepEqual(blocks.map(block => block.page), [false, false, true]);
  assert.deepEqual(blocks.map(block => block.master !== undefined), [true, true, true]);
  assert.equal(masters.length, 3);
});

it("keeps all four margins on their sections and resets omitted margins", async () => {
  const first = section('w:top="1200" w:bottom="1500" w:left="1800" w:right="2100"');
  const second = section('w:top="2160" w:bottom="2880" w:left="2880" w:right="2160"');
  const {blocks, masters} = await convert(document(paragraph("First", first) + paragraph("Second") + paragraph("Last", second) + paragraph("Default") + section()));
  assert.deepEqual(blocks.map(block => block.text), ["First", "Second", "Last", "Default"]);
  assert.deepEqual(blocks.map(block => block.margins), [["60pt", "75pt", "90pt", "105pt"], ["108pt", "144pt", "144pt", "108pt"], ["108pt", "144pt", "144pt", "108pt"], ["72pt", "72pt", "72pt", "72pt"]]);
  assert.deepEqual(blocks.map(block => block.page), [false, false, false, false]);
  assert.deepEqual(blocks.map(block => block.master !== undefined), [true, true, false, true]);
  assert.equal(blocks[2]!.master, undefined, "ordinary paragraphs inherit without restarting the page style");
  assert.equal(masters.length, 3);
});

it("carries the new margins past a break marker onto a table", async () => {
  const input = document(paragraph("First", section('w:left="1800"'), '<w:br w:type="page"/>') + '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>' + paragraph("Cell") + '</w:tc></w:tr></w:tbl>' + section('w:left="2880"'));
  const {blocks} = await convert(input);
  assert.deepEqual(blocks.map(block => [block.text, block.margins[2], block.page]), [["First", "90pt", false], ["Cell", "144pt", true]]);
  assert.deepEqual(blocks.map(block => block.master !== undefined), [true, true]);
});

for (const name of ["docx-odt-section-margins", "docx-odt-section-landscape"])
for (const mode of ["file", "command", "input limit", "output limit", "cancel"] as const) it(`preserves section layout and atomic output through ${mode} (${name})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(name), saved = encode("previous");
  const controller = new AbortController(), failure = new Error(mode);
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const pending = mode === "command" ? createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr
    }) : runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(failure); return fs.publish!(...args);}} : fs,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, stdout, stderr
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0);
      const {blocks} = inspect(await readFuseFile(fs, "/source.odt"));
      assert.deepEqual(blocks.map(block => block.margins[2]), ["90pt", name.endsWith("margins") ? "144pt" : "90pt"]);
      assert.deepEqual(blocks.map(block => block.dimensions), [["612pt", "792pt"], name.endsWith("margins") ? ["612pt", "792pt"] : ["792pt", "612pt"]]);
      assert.deepEqual(blocks.map(block => block.master !== undefined), [true, true]);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
