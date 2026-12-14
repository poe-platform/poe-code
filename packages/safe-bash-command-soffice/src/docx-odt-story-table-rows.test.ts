import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const paragraph = (value: string) => `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${value}</w:t></w:r></w:p>`;
const row = (...cells: string[]) => `<w:tr>${cells.map((value, index) => `<w:tc><w:tcPr><w:tcW w:w="${index === 0 ? 1200 : 2800}" w:type="dxa"/></w:tcPr>${paragraph(value)}</w:tc>`).join("")}</w:tr>`;
const table = (rows: string[]) => `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="2800"/></w:tblGrid>${rows.join("")}</w:tbl>`;
function source(story: string) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("Body")}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
  });
}
function inspect(output: Uint8Array, expected: (string | string[])[], widths = expected.filter(Array.isArray).map(() => 200), columns = expected.filter(Array.isArray).map(() => [60, 139.95])) {
  const parts = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Body"]);
  for (const kind of ["header", "footer"]) {
    const story = styles.find(node => node.localName === kind)!;
    const tables = story.children.filter(node => node.localName === "table");
    assert.deepEqual(story.children.map(node => node.localName), expected.map(block => Array.isArray(block) ? "table" : "p"), kind);
    assert.deepEqual(story.children.map(node => node.localName === "table" ? node.children.filter(child => child.localName === "table-row").map(text) : text(node)), expected, kind);
    assert.equal(new Set(tables.map(table => attr(table, "name"))).size, tables.length);
    for (const [index, table] of tables.entries()) {
      const styleName = attr(table, "style-name");
      assert.ok(styleName, `${kind} table must bind its width style`);
      const style = styles.find(node => node.localName === "style" && attr(node, "name") === styleName)!;
      assert.equal(attr(style, "family"), "table");
      const properties = style.children.find(node => node.localName === "table-properties")!;
      assert.equal(attr(properties, "width"), `${widths[index]}pt`);
      assert.equal(attr(properties, "align"), "left");
      assert.deepEqual(table.children.filter(node => node.localName === "table-column").map(column => {
        const columnStyle = styles.find(node => node.localName === "style" && attr(node, "name") === attr(column, "style-name"));
        assert.ok(columnStyle, `${kind} column must bind its width style`);
        assert.equal(attr(columnStyle, "family"), "table-column");
        return attr(columnStyle.children.find(node => node.localName === "table-column-properties")!, "column-width");
      }), columns[index]!.map(width => `${width}pt`));
      assert.ok(table.children.every(node => ["table-column", "table-row"].includes(node.localName)));
      for (const row of table.children.filter(node => node.localName === "table-row")) {
        assert.equal(row.children.length, 2);
        for (const cell of row.children) assert.deepEqual(cell.children.map(node => node.localName), ["p"]);
      }
    }
    for (const span of [...elements(story)].filter(node => node.localName === "span")) {
      const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
      assert.equal(attr(style.children[0]!, "font-weight"), "bold");
    }
  }
}

// Recorded LibreOffice WASM 2.7.2 graph: one source table retains both rows;
// two source tables retain separate table containers.
for (const shape of ["multi", "single", "separate", "adjacent", "paragraph"] as const) it(`preserves header/footer table identity (${shape})`, async () => {
  const first = row("A1", "B1"), second = row("A2", "B2");
  const story = shape === "multi" ? table([first, second]) : shape === "single" ? table([first]) : shape === "paragraph" ? "" : table([first]) + (shape === "separate" ? paragraph("Between") : "") + table([second]);
  const input = source(story + paragraph("After table")), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, [...(shape === "multi" ? [["A1B1", "A2B2"]] : shape === "single" ? [["A1B1"]] : shape === "paragraph" ? [] : [["A1B1"], ...(shape === "separate" ? ["Between"] : []), ["A2B2"]]), "After table"]);
  assert.deepEqual(input, original);
});

// Blank source paragraphs remain editable, including unstyled self-closing ones.
for (const blocks of [
  [["A1B1"]],
  ["", ["A1B1"]],
  [["A1B1"], ""],
  ["", ["A1B1"], ""],
  [["A1B1"], "", ["A1B1"]],
  [["A1B1"], "Between", ["A1B1"]],
  [["A1B1"], ["A1B1"]]
] satisfies (string | string[])[][]) it(`preserves authored story blocks ${JSON.stringify(blocks)}`, async () => {
  const input = source(blocks.map(block => Array.isArray(block) ? table([row("A1", "B1")]) : block ? paragraph(block) : "<w:p/>").join(""));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, blocks);
  assert.deepEqual(input, original);
});

// Recorded LibreOffice WASM 2.7.2: 288pt tables retain a 4in width,
// 144:288pt columns retain their 1:2 allocation across the full text area.
for (const [left, right] of [[96, 192], [144, 288], [144, 144], [108, 108], [216, 216]] as const) it(`preserves ${left}:${right}pt header/footer columns independently of separate tables`, async () => {
  const width = left + right;
  const cells = ["A", "B"].map((value, index) => `<w:tc><w:tcPr><w:tcW w:w="${[left, right][index]! * 20}" w:type="dxa"/></w:tcPr>${paragraph(value)}</w:tc>`).join("");
  const narrow = `<w:tbl><w:tblPr><w:tblW w:w="${width * 20}" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="${left * 20}"/><w:gridCol w:w="${right * 20}"/></w:tblGrid><w:tr>${cells}</w:tr><w:tr>${cells}</w:tr></w:tbl>`;
  const input = source(narrow + paragraph("Between") + table([row("Separate", "Table")]) + paragraph("After table")), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, [["AB", "AB"], "Between", ["SeparateTable"], "After table"], [width, 200], [[left === right ? left : left - 0.05, left === right ? right - 0.05 : right], [60, 139.95]]);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "nested table"] as const) it(`retains story tables with bounded IO and atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(mode === "nested table" ? table([row("A1", "B1") + `<w:tr><w:tc>${table([row("Nested", "Cell")])}</w:tc></w:tr>`]) : table([row("A1", "B1"), row("A2", "B2")]) + paragraph("After table"));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<table:table-row>")) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      return backing.publish!(...args);
    }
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
      inspect(await readFuseFile(backing, "/source.odt"), [["A1B1", "A2B2"], "After table"]);
    } else {
      if (mode === "nested table" || mode === "storage") {
        assert.equal((await pending).exitCode, 1);
        assert.ok(diagnostic.includes(mode === "storage" ? "conversion failed: storage" : "nested DOCX"), diagnostic);
      } else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
