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
function document(widths: number[], story = false): Uint8Array {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const table = `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/>${story ? "" : '<w:tblLayout w:type="fixed"/>'}</w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>${[1, 2].map(row => `<w:tr>${widths.map((width, column) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>R${row}C${column + 1}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${story ? "<w:p/>" : table}<w:sectPr>${story ? '<w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/>' : ""}</w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${table}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${table}</w:ftr>`)
  });
}
function inspect(output: Uint8Array, story = false) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get(story ? "styles.xml" : "content.xml")), {retainContent: true}))];
  return nodes.filter(node => node.localName === "table").map(table => {
    const properties = (node: XmlElement) => nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!.children[0]!;
    return {width: attr(properties(table), "width"),
      columns: table.children.filter(node => node.localName === "table-column").map(node => attr(properties(node), "column-width")),
      cells: [...elements(table)].filter(node => node.localName === "table-cell").map(text)};
  });
}
// Absolute twips recorded from LibreOffice WASM 2.7.2 ODT exports.
const cases = [
  [[4800], [4800]],
  [[2400, 2400], [2400, 2399]], [[1600, 3200], [1599, 3200]],
  [[3200, 1600], [3200, 1599]], [[1200, 3600], [1200, 3599]],
  [[1440, 3360], [1440, 3359]], [[2000, 2800], [2000, 2799]],
  [[1000, 3800], [999, 3800]], [[1001, 3799], [1000, 3799]],
  [[1599, 3201], [1598, 3201]], [[1601, 3199], [1600, 3199]],
  [[1000, 2000], [999, 2000]], [[2000, 4000], [1999, 4000]],
  [[800, 1600], [799, 1600]], [[2000, 2000], [2000, 1999]],
  [[2401, 2399], [2400, 2399]], [[1920, 2880], [1920, 2879]],
  [[1200, 2400], [1199, 2400]], [[2880, 5760], [2879, 5760]],
  [[1920, 3840], [1919, 3840]], [[4320, 1440], [4320, 1439]],
  [[720, 2160, 2880], [720, 2160, 2880]],
  [[720, 1440, 2160, 1440], [720, 1440, 2160, 1439]],
  [[533, 533, 533, 533, 533, 533, 533, 533, 533], [532, 533, 533, 533, 534, 533, 533, 533, 532]],
  [[534, 534, 534, 534, 534, 534, 534, 534, 528], [534, 534, 534, 534, 534, 534, 534, 534, 527]],
  [[532, 532, 532, 532, 532, 532, 532, 532, 544], [531, 533, 532, 531, 533, 532, 531, 533, 543]],
  [[600, 600, 600, 600, 600, 600, 600, 600], [600, 600, 600, 600, 600, 600, 600, 599]],
  [[599, 599, 599, 599, 599, 599, 599, 607], [599, 600, 598, 599, 599, 599, 598, 607]],
  [[1600, 1600, 1600], [1600, 1600, 1600]],
  [[1599, 1599, 1602], [1598, 1600, 1602]],
  [[800, 800, 800, 800, 800, 800], [800, 799, 801, 800, 799, 800]],
  [[799, 799, 799, 799, 799, 805], [799, 798, 800, 798, 800, 804]],
  [[480, 480, 480, 480, 480, 480, 480, 480, 480, 480], [480, 480, 480, 480, 480, 480, 480, 480, 480, 479]],
  [[479, 479, 479, 479, 479, 479, 479, 479, 479, 489], [479, 480, 478, 479, 479, 479, 478, 479, 479, 489]],
  [[533, 533, 533, 533, 533, 533, 533, 533, 536], [533, 533, 533, 534, 531, 535, 532, 532, 536]]
];
for (const [widths, expected] of cases) for (const story of [false, true]) it(`quantizes ${story ? "story" : "body"} columns ${widths}`, async () => {
  const input = document(widths!, story), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const tables = inspect(files.get("/source.odt")!, story);
  assert.equal(tables.length, story ? 2 : 1);
  for (const table of tables) {
    assert.ok(table.width && table.width.endsWith("pt"));
    assert.ok(Math.abs(Number(table.width.slice(0, -2)) * 20 - widths!.reduce((a, b) => a + b, 0)) < 1e-8);
    assert.deepEqual(table.columns, expected!.map(width => `${width / 20}pt`));
    assert.deepEqual(table.cells, [1, 2].flatMap(row => widths!.map((_, column) => `R${row}C${column + 1}`)));
  }
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps column quantization export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document([1600, 1600, 1600]), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:column-width="80pt"')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt"))[0]!.columns, ["80pt", "80pt", "80pt"]);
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
