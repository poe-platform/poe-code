import assert from "node:assert/strict";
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
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function document(color?: string, based = false, target = "auto", neighbor = false, rowFill = false): Uint8Array {
  const table = (styled: boolean) => `<w:tbl><w:tblPr>${styled ? '<w:tblStyle w:val="TableTest"/>' : ""}<w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblLook w:firstRow="1" w:noHBand="1" w:noVBand="1"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${[0, 1].map(row => `<w:tr>${[0, 1].map(column => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="${styled && row === 0 && column === 0 ? target : "auto"}"/></w:tcPr><w:p><w:r><w:t>${row === 0 && column === 0 ? "Target cell" : `Other ${row}${column}`}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${table(!!color)}${neighbor ? table(false) : ""}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:styleId="TableTest">${based ? '<w:basedOn w:val="TableBase"/>' : `<w:tcPr><w:shd w:val="clear" w:fill="${color ?? "auto"}"/></w:tcPr>`}${rowFill ? '<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:val="clear" w:fill="FF0000"/></w:tcPr></w:tblStylePr>' : ""}</w:style><w:style w:type="table" w:styleId="TableBase"><w:tcPr><w:shd w:val="clear" w:fill="FF00FF"/></w:tcPr></w:style></w:styles>`)
  });
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const background = (element: XmlElement) => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(element, "style-name"))!;
    return attr(style.children.find(node => node.localName === `${element.localName}-properties`)!, "background-color")?.toLowerCase() ?? "transparent";
  };
  return nodes.filter(node => node.localName === "table").map(table => ({
    background: background(table),
    rows: table.children.filter(node => node.localName === "table-row").map(row => row.children.filter(node => node.localName === "table-cell").map(cell => ({
      background: background(cell), text: [...elements(cell)].filter(node => node.localName === "p").map(text).join("")
    })))
  }));
}
const expected = (background: string, target = "transparent") => ({background, rows: [
  [{background: target, text: "Target cell"}, {background: "transparent", text: "Other 01"}],
  [{background: "transparent", text: "Other 10"}, {background: "transparent", text: "Other 11"}]
]});

// Recorded LibreOffice WASM 2.7.2 controls: table frame owns the backdrop;
// explicit automatic cell fills remain transparent. Extra controls cover conditional
// resets and opaque cell fills that happen to equal the table backdrop.
for (const [name, color, based, target, neighbor, rowFill] of [
  ["plain", undefined, false, "auto", false, false], ["cyan", "00FFFF", false, "auto", false, false],
  ["basedOn", "FF00FF", true, "auto", false, false], ["green", "008000", false, "auto", false, false],
  ["white", "FFFFFF", false, "auto", false, false], ["mixed", "00FFFF", false, "008000", false, false],
  ["neighbor", "00FFFF", false, "auto", true, false], ["transparent reset", "00FFFF", false, "auto", false, true],
  ["same-color opaque cell", "00FFFF", false, "00FFFF", false, false]
] as const) it(`preserves editable table and cell background ownership (${name})`, async () => {
  const input = document(color, based, target, neighbor, rowFill), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const tables = inspect(files.get("/source.odt")!);
  assert.deepEqual(tables, [expected(color ? `#${color.toLowerCase()}` : "transparent", target === "auto" ? "transparent" : `#${target.toLowerCase()}`), ...(neighbor ? [expected("transparent")] : [])]);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps table background export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("00FFFF", false, "008000", true), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:background-color="#00ffff"')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), [expected("#00ffff", "#008000"), expected("transparent")]);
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
