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
function document(bidi: number | undefined, alignment = "left", widths = [1600, 3200]): Uint8Array {
  const rows = [1, 2].map(row => `<w:tr>${widths.map((width, column) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${column ? '<w:textDirection w:val="tbRl"/>' : ""}</w:tcPr><w:p><w:r><w:t>R${row}C${column + 1}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("");
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr>${bidi === undefined ? "" : `<w:bidiVisual w:val="${bidi}"/>`}<w:jc w:val="${alignment}"/></w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>${rows}</w:tbl></w:body></w:document>`)});
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const table = nodes.find(node => node.localName === "table")!;
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(table, "style-name"))!;
  const properties = style.children.find(node => node.localName === "table-properties")!;
  const cells = nodes.filter(node => node.localName === "table-cell");
  const directions = cells.map(cell => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(cell, "style-name"))!;
    return attr(style.children.find(node => node.localName === "table-cell-properties")!, "writing-mode");
  });
  return {direction: attr(properties, "writing-mode"), alignment: attr(properties, "align"), text: cells.map(text), directions,
    widths: nodes.filter(node => node.localName === "table-column-properties").map(node => attr(node, "column-width"))};
}

// Recorded LibreOffice WASM 2.7.2 controls preserve logical column order and
// select rl-tb at the table, independently of individual cell text direction.
for (const bidi of [undefined, 0, 1]) for (const alignment of ["left", "center", "right"]) for (const widths of [[2400, 2400], [1600, 3200]]) {
  it(`exports table visual order: bidi=${bidi}, ${alignment}, ${widths}`, async () => {
    const input = document(bidi, alignment, widths), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const actual = inspect(files.get("/source.odt")!);
    assert.equal(actual.direction, bidi === 1 ? "rl-tb" : undefined);
    assert.equal(actual.alignment, alignment);
    assert.deepEqual(actual.text, ["R1C1", "R1C2", "R2C1", "R2C2"]);
    assert.deepEqual(actual.directions, [undefined, "tb-rl", undefined, "tb-rl"]);
    assert.deepEqual(actual.widths, widths[0] === 2400 ? ["120pt", "119.95pt"] : ["79.95pt", "160pt"]);
    assert.deepEqual(input, original);
  });
}

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps table direction export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(1), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:writing-mode="rl-tb"')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.equal(inspect(await readFuseFile(backing, "/source.odt")).direction, "rl-tb");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached);
    assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
