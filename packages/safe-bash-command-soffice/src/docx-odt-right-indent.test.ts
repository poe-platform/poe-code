import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function document(properties: string[], cell = false): Uint8Array {
  const paragraphs = properties.map((property, index) => `<w:p><w:pPr>${property}</w:pPr><w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${cell ? `<w:tbl><w:tblPr><w:tblCellMar><w:right w:w="140" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tr><w:tc>${paragraphs}</w:tc></w:tr></w:tbl>` : paragraphs}<w:sectPr><w:pgMar w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  return nodes.filter(node => node.localName === "p").map(paragraph => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    return {right: attr(properties, "margin-right"), left: attr(properties, "margin-left"), first: attr(properties, "text-indent")};
  });
}

for (const cell of [false, true]) it(`preserves signed right indentation and scoped neighbors in ${cell ? "cells" : "body"}`, async () => {
  const cases = [
    ["", 0], ['<w:ind w:right="0"/>', 0], ['<w:ind w:right="400"/>', 20],
    ['<w:ind w:right="800"/>', 40], ['<w:ind w:right="-400"/>', -20],
    ['<w:ind w:right="800" w:left="400"/>', 40],
    ['<w:ind w:right="800" w:firstLine="400"/>', 40],
    ['<w:ind w:right="800" w:hanging="400"/>', 40]
  ] as const;
  const input = document(cases.flatMap(([property]) => [property, ""]), cell), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const paragraphs = inspect(files.get("/source.odt")!);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  assert.equal(attr(styles.find(node => node.localName === "page-layout-properties")!, "margin-right"), "72pt");
  if (cell) {
    const nodes = [...elements(parseXml(decode(parts.get("content.xml"))))];
    assert.equal(attr(nodes.find(node => node.localName === "table-cell-properties")!, "padding-right"), "7pt");
  }
  assert.deepEqual(paragraphs.map(p => Number.parseFloat(p.right ?? "0")), cases.flatMap(([, right]) => [right, 0]));
  if (!cell) {
    assert.equal(paragraphs[10]!.left, "20pt");
    assert.equal(paragraphs[12]!.first, "20pt");
    assert.equal(paragraphs[14]!.first, "-20pt");
  }
});
for (const position of [0, 1, 2]) it(`preserves right indentation on cell paragraph ${position + 1}`, async () => {
  const input = document(Array.from({length: 3}, (_, index) => index === position ? '<w:ind w:right="360"/>' : ""), true);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!).map(p => Number.parseFloat(p.right ?? "0")), Array.from({length: 3}, (_, index) => index === position ? 18 : 0));
});

for (const cell of [false, true]) for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps right-indent ODT IO bounded and publication atomic (${mode}, ${cell ? "cell" : "body"})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(['<w:ind w:right="800"/>'], cell), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:margin-right="40pt"')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.equal(inspect(await readFuseFile(backing, "/source.odt"))[0]?.right, "40pt");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

// Right margins recorded from LibreOffice WASM 2.7.2 exports of these reduced inputs.
for (const [name, expected] of [
  ["odt-paragraph-right-indent-plain", 0], ["odt-paragraph-right-indent-zero", 0],
  ["odt-paragraph-right-indent-right20", 20], ["odt-paragraph-right-indent-right40", 40],
  ["odt-paragraph-right-indent-left20-right40", 40], ["odt-paragraph-right-indent-first20-right40", 40],
  ["odt-paragraph-right-indent-hanging20-right40", 40], ["odt-paragraph-right-indent-negative-right20", -20],
  ["odt-cell-para-props-indent-right-0", 0], ["odt-cell-para-props-indent-right-360", 18]
] as const) it(`preserves recorded right margin: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-right-indent/${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const right = inspect(files.get("/source.odt")!).map(p => Number.parseFloat(p.right ?? "0"));
  if (name.startsWith("odt-cell")) assert.deepEqual(right, [...Array.from({length: 8}, () => [0, expected, 0]).flat(), 0]);
  else assert.deepEqual(right, [expected]);
});
