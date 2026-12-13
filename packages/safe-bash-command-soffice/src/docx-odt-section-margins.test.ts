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
const section = (margins = "") => `<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="12240" w:h="15840"/>${margins ? `<w:pgMar ${margins}/>` : ""}</w:sectPr>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

// Supplied LibreOffice WASM 2.7.2 ODT rereads put the first glyph at x90.1pt
// on page one and x144.1pt on page two; equal and single-section controls use 90.1pt.
for (const [name, lefts, masters] of [
  ["docx-odt-section-margins", ["90pt", "90pt", "144pt"], 2],
  ["docx-odt-page-break/section-equal", ["90pt", "90pt", "90pt"], 1],
  ["docx-odt-page-break/section-single", ["90pt", "90pt", "90pt"], 1]
] as const) it(`retains supplied section margins (${name})`, async () => {
  const result = await convert(fixture(name));
  assert.deepEqual(result.blocks.map(block => block.text), ["First section", "", "Second section"]);
  assert.deepEqual(result.blocks.map(block => block.margins[2]), lefts);
  assert.deepEqual(result.blocks.map(block => block.page), [false, false, !name.endsWith("single")]);
  assert.equal(result.masters.length, masters);
});

it("keeps all four margins on their sections and resets omitted margins", async () => {
  const first = section('w:top="1200" w:bottom="1500" w:left="1800" w:right="2100"');
  const second = section('w:top="2160" w:bottom="2880" w:left="2880" w:right="2160"');
  const {blocks, masters} = await convert(document(paragraph("First", first) + paragraph("Second") + paragraph("Last", second) + paragraph("Default") + section()));
  assert.deepEqual(blocks.map(block => block.text), ["First", "Second", "Last", "Default"]);
  assert.deepEqual(blocks.map(block => block.margins), [["60pt", "75pt", "90pt", "105pt"], ["108pt", "144pt", "144pt", "108pt"], ["108pt", "144pt", "144pt", "108pt"], ["72pt", "72pt", "72pt", "72pt"]]);
  assert.deepEqual(blocks.map(block => block.page), [false, true, false, true]);
  assert.equal(blocks[2]!.master, undefined, "ordinary paragraphs inherit without restarting the page style");
  assert.equal(masters.length, 3);
});

it("carries the new margins past a break marker onto a table", async () => {
  const input = document(paragraph("First", section('w:left="1800"'), '<w:br w:type="page"/>') + '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>' + paragraph("Cell") + '</w:tc></w:tr></w:tbl>' + section('w:left="2880"'));
  const {blocks} = await convert(input);
  assert.deepEqual(blocks.map(block => [block.text, block.margins[2], block.page]), [["First", "90pt", false], ["Cell", "144pt", true]]);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel"] as const) it(`preserves section margins and atomic output through ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("docx-odt-section-margins"), saved = encode("previous");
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
      assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).blocks.map(block => block.margins[2]), ["90pt", "90pt", "144pt"]);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
