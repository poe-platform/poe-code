import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
// Reference package exported by @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM 24.8).
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt/source.docx", import.meta.url)));
const oracle = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt/wasm.odt", import.meta.url))));
function* elements(root: XmlElement): Generator<XmlElement> { yield root; for (const child of root.children) yield* elements(child); }
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function paragraphText(node: XmlElement): string {
  if (node.localName === "s") return " ";
  if (node.localName === "line-break") return "\n";
  return node.content.map(child => child.kind === "element" ? paragraphText(child) : child.text).join("");
}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const header = new DataView(bytes.buffer, bytes.byteOffset);
  assert.equal(header.getUint16(8, true), 0, "mimetype is stored");
  assert.equal(header.getUint16(28, true), 0, "mimetype has no extra fields");
  assert.equal(decode(bytes.subarray(30, 38)), "mimetype", "mimetype is first");
  for (const [name, bytes] of parts) if (name.endsWith(".xml")) parseXml(decode(bytes));
  const content = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  for (const node of manifest.filter(node => node.localName === "file-entry")) {
    const path = attr(node, "full-path")!;
    if (path !== "/") assert.ok(parts.has(path), `manifest member ${path}`);
  }
  for (const node of [...content, ...styles]) {
    if (node.localName === "image") {
      const path = attr(node, "href")!;
      assert.ok(parts.has(path), `image member ${path}`);
      assert.ok(manifest.some(node => attr(node, "full-path") === path && attr(node, "media-type")?.startsWith("image/")));
    }
    const style = attr(node, "style-name");
    if (style) assert.ok([...content, ...styles].some(node => attr(node, "name") === style), `style ${style}`);
  }
  return {parts, content, styles};
}
const modes = ["async", "file", "command"] as const;

// Recorded LibreOffice WASM 2.7.2 output retains two paragraphs in each
// of the eight cells, with no manual line breaks (17 paragraphs in total).
for (const mode of modes) it(`preserves authored table-cell paragraphs in ODT (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt/two-paragraphs.docx", import.meta.url)));
  const result = await convert(mode, input);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  const cells = content.filter(node => node.localName === "table-cell");
  assert.equal(cells.length, 8);
  assert.equal(content.filter(node => node.localName === "p").length, 17);
  assert.equal(content.filter(node => node.localName === "line-break").length, 0);
  for (const [index, cell] of cells.entries()) {
    const label = `R${Math.floor(index / 2) + 1}C${index % 2 + 1}`;
    assert.deepEqual(cell.children.map(node => node.localName), ["p", "p"]);
    assert.deepEqual(cell.children.map(paragraphText), [label, `${label} SECOND`]);
  }
  assert.deepEqual(content.filter(node => node.localName === "table-column-properties").map(node => attr(node, "column-width")), ["120pt", "119.95pt"]);
  assert.ok(content.some(node => node.localName === "table-properties" && attr(node, "width") === "240pt" && attr(node, "align") === "left"));
  for (const style of content.filter(node => node.localName === "style")) {
    const properties = style.children.find(node => node.localName === "text-properties");
    if (!properties) continue;
    assert.equal(attr(properties, "font-family"), "Times New Roman");
    assert.equal(attr(properties, "font-size"), attr(style, "family") === "paragraph" ? "11pt" : "12pt");
  }
});

it("keeps empty cell paragraphs and styled manual breaks distinct from paragraph boundaries", async () => {
  const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p/><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>café</w:t><w:br/><w:t>second</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>tail</w:t><w:cr/></w:r></w:p><w:p/><w:p><w:r><w:rPr><w:color w:val="123456"/></w:rPr><w:t>next</w:t></w:r></w:p><w:p/></w:tc></w:tr><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl></w:body></w:document>')});
  const result = await convert("file", input);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  const cells = content.filter(node => node.localName === "table-cell");
  const paragraphs = cells[0]!.children;
  assert.deepEqual(paragraphs.map(node => node.localName), ["p", "p", "p", "p", "p"]);
  assert.deepEqual(paragraphs.map(paragraphText), ["", "café\nsecondtail\n", "", "next", ""]);
  assert.equal([...elements(paragraphs[1]!)].filter(node => node.localName === "line-break").length, 2);
  const spans = content.filter(node => node.localName === "span");
  for (const [label, property, value] of [["café", "font-weight", "bold"], ["second", "font-weight", "bold"], ["tail", "font-style", "italic"], ["next", "color", "#123456"]]) {
    const span = spans.find(node => paragraphText(node).includes(label!))!;
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    assert.equal(attr(style.children[0]!, property!), value);
  }
  assert.deepEqual(cells[1]!.children.map(node => node.localName), ["p"]);
});

it("preserves an all-merged table's grid, styled text and trailing picture", async () => {
  const image = readZipArchiveEntries(fixture).get("word/media/image1.png")!;
  const source = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="2880"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:t>Before</w:t></w:r><w:r><w:drawing><wp:inline><wp:extent cx="457200" cy="457200"/><a:blip r:embed="image"/></wp:inline></w:drawing></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="image" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>'),
    "word/media/image1.png": image
  });
  const result = await convert("command", source);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content, parts} = inspect(result.output);
  assert.equal(content.filter(node => node.localName === "table-column").length, 2);
  assert.equal(content.filter(node => node.localName === "covered-table-cell").length, 1);
  const cell = content.find(node => node.localName === "table-cell")!;
  assert.equal(attr(cell, "number-columns-spanned"), "2");
  assert.deepEqual(cell.children[0]!.children.map(node => node.localName), ["span", "frame"]);
  assert.equal(cell.children[0]!.children[0]!.text, "Before");
  assert.ok(content.some(node => attr(node, "font-weight") === "bold" && attr(node, "color") === "#123456"));
  const frame = content.find(node => node.localName === "frame")!;
  assert.equal(attr(frame, "width"), "36pt");
  assert.equal(attr(frame, "height"), "36pt");
  assert.deepEqual(parts.get(attr(content.find(node => node.localName === "image")!, "href")!), image);
});

for (const name of ["merged-table", "docx-odt-merged-wide"]) it(`preserves the supplied ${name} horizontal merge and column widths`, async () => {
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt/${name}.docx`, import.meta.url)));
  const result = await convert("command", source);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  const rows = content.filter(node => node.localName === "table-row");
  assert.deepEqual(rows.map(row => row.children.map(cell => cell.localName)), [
    ["table-cell", "covered-table-cell"], ["table-cell", "table-cell"]
  ]);
  assert.equal(attr(rows[0]!.children[0]!, "number-columns-spanned"), "2");
  assert.deepEqual(rows[1]!.children.map(cell => [...elements(cell)].map(node => node.text).join("")), ["LEFT", "RIGHT"]);
  assert.deepEqual(content.filter(node => node.localName === "table-column-properties").map(node => attr(node, "column-width")), ["216pt", "215.95pt"]);
  assert.ok(content.some(node => node.localName === "table-properties" && attr(node, "width") === "432pt"));
});

it("keeps ordinary cells at their grid positions across multiple merged rows", async () => {
  const cell = (label: string, span = 1) => `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/><w:shd w:fill="123456"/></w:tcPr><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${label}</w:t></w:r></w:p></w:tc>`;
  const source = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="2880"/><w:gridCol w:w="4320"/></w:tblGrid>
    <w:tr>${cell("MERGED", 2)}${cell("RIGHT")}</w:tr>
    <w:tr>${cell("LEFT")}${cell("MERGED", 2)}</w:tr>
    <w:tr>${cell("ALL", 3)}</w:tr>
    <w:tr>${cell("LEFT")}${cell("MIDDLE")}${cell("RIGHT")}</w:tr>
    </w:tbl></w:body></w:document>`)});
  const result = await convert("file", source);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  const rows = content.filter(node => node.localName === "table-row");
  assert.deepEqual(rows.map(row => row.children.map(cell => cell.localName === "covered-table-cell" ? "covered" : attr(cell, "number-columns-spanned") ?? "1")), [
    ["2", "covered", "1"], ["1", "2", "covered"], ["3", "covered", "covered"], ["1", "1", "1"]
  ]);
  assert.deepEqual(rows.map(row => row.children.map(cell => [...elements(cell)].map(node => node.text).join(""))), [
    ["MERGED", "", "RIGHT"], ["LEFT", "MERGED", ""], ["ALL", "", ""], ["LEFT", "MIDDLE", "RIGHT"]
  ]);
  assert.equal(content.filter(node => attr(node, "font-weight") === "bold").length, 8);
  assert.equal(content.filter(node => attr(node, "background-color") === "#123456").length, 8);
});
async function convert(mode: typeof modes[number], input: Uint8Array, format = "odt") {
  const fs = createMemoryFuseFileSystem(), previous = encode("previous"), source = input.slice();
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", previous);
  const files = new Map([["/source.docx", input], ["/source.odt", previous]]);
  const args = ["--headless", "--convert-to", format, "/source.docx"];
  let stderr = "", stdout = "";
  const options = {filesystem: fs, stdout: {async write(bytes: Uint8Array) {stdout += decode(bytes);}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
  const result = mode === "async" ? await runSofficeCli(args, files) : mode === "file" ? await runSofficeFileCli(args, options) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: options.stdout, stderr: options.stderr
  });
  assert.deepEqual(mode === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), source);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, stdout: "stdout" in result ? result.stdout : stdout, output: mode === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt")};
}

for (const mode of modes) it(`exports the DOCX body, header and original image to a valid ODT (${mode})`, async () => {
  const result = await convert(mode, fixture);
  assert.equal(result.exitCode, 0, result.stderr);
  const {parts, content, styles} = inspect(result.output);
  assert.ok(decode(parts.get("content.xml")).includes("ROUNDTRIP"));
  assert.ok(styles.some(node => node.localName === "header"));
  assert.ok(decode(parts.get("styles.xml")).includes("HEADER"));
  assert.ok(decode(oracle.get("styles.xml")).includes("HEADER preserved"));
  const images = content.filter(node => node.localName === "image");
  assert.equal(images.length, 1);
  assert.deepEqual(parts.get(attr(images[0]!, "href")!), readZipArchiveEntries(fixture).get("word/media/image1.png"));
  const frame = content.find(node => node.localName === "frame")!;
  assert.equal(attr(frame, "width"), "36pt"); assert.equal(attr(frame, "height"), "36pt");
  assert.ok(result.stdout.includes("using filter : writer8"));
});

it("preserves basic paragraph, run and table controls with the writer8 filter", async () => {
  const entries = readZipArchiveEntries(fixture);
  entries.set("word/document.xml", encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:pPr><w:jc w:val="center"/><w:ind w:left="720" w:firstLine="240"/><w:spacing w:before="120" w:after="240"/></w:pPr><w:r><w:rPr><w:b/><w:i/><w:color w:val="123456"/><w:sz w:val="28"/></w:rPr><w:t>Bold é &amp; styled</w:t></w:r><w:r><w:t> plain</w:t></w:r></w:p>
    <w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="2880"/></w:tblGrid><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:r><w:t>First</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:shd w:fill="FFFF00"/></w:tcPr><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Second</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`));
  const result = await convert("file", createStoredZipArchive(Object.fromEntries(entries)), "odt:writer8");
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  assert.equal(content.filter(node => node.localName === "table-cell").length, 2);
  assert.equal(content.filter(node => node.localName === "table-header-rows").length, 1);
  assert.ok(content.some(node => attr(node, "font-weight") === "bold" && attr(node, "font-size") === "14pt" && attr(node, "color") === "#123456"));
  assert.ok(content.some(node => attr(node, "text-align") === "center" && attr(node, "margin-left") === "36pt" && attr(node, "text-indent") === "12pt"));
  assert.ok(content.some(node => attr(node, "column-width") === "71.95pt"));
  assert.ok(content.some(node => attr(node, "column-width") === "144pt"));
  assert.ok(content.some(node => node.localName === "table-properties" && attr(node, "width") === "216pt"));
  assert.ok(content.some(node => attr(node, "background-color")?.toUpperCase() === "#FFFF00"));
});

for (const fixturePath of ["docx-odt-cell-mark-family/odt-cell-boundaries-font-Mono-None", "docx-odt-body-page/page-complex-2", "docx-odt-uppercase/caps-1", "docx-odt/two-paragraphs", "docx-odt-vertical-merge/merged", "docx-odt-character-outline/outline-1", "docx-odt-character-shadow/shadow-1", "docx-odt-character-emboss/emboss-1", "docx-odt-character-emboss/imprint-1", "docx-odt-character-position/position-mixed--6", "docx-odt-character-position/position-mixed-6", "docx-odt-character-position/position-mixed-0"])
for (const mode of ["cancel", "budget", "input-budget", "storage", "cancel-storage"] as const) it(`preserves source and destination on ODT ${mode} (${fixturePath})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled"), previous = encode("previous");
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixturePath}.docx`, import.meta.url)));
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", previous);
  const write = PagedStorage.prototype.write, scratch = new Set<unknown>();
  let written = 0, opened = 0;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    written += bytes.length;
    if (written > 2048) {
      await this.prepare();
      if (mode === "storage") throw failure;
      if (mode === "cancel-storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {controller.abort(failure); return target.publish!(...args);};
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof fs.createAnonymous>>) => {const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;};
    if (key === "release") return async (...args: Parameters<typeof fs.release>) => {scratch.delete(args[1]); return target.release(...args);};
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : mode === "input-budget" ? {maxInputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}}), error => mode === "budget" || mode === "input-budget" ? error instanceof RangeError : error === failure);
  if (mode !== "input-budget") assert.ok(opened > 0, "caller storage exercised");
  assert.equal(scratch.size, 0, "caller storage released");
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/source.odt"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

it("rejects broken or external image relationships without replacing ODT output", async () => {
  for (const target of ['Target="media/missing.png"', 'Target="https://example.test/private.png" TargetMode="External"']) {
    const entries = readZipArchiveEntries(fixture);
    entries.set("word/_rels/document.xml.rels", encode(decode(entries.get("word/_rels/document.xml.rels")).replace('Target="media/image1.png"', target)));
    const result = await convert("file", createStoredZipArchive(Object.fromEntries(entries)));
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, encode("previous"));
  }
});

it("keeps unsupported ODT routes, filters and the synchronous API explicit", async () => {
  const previous = encode("previous");
  for (const [input, format, sync] of [["/source.docx", "odt:wrong", false], ["/source.xlsx", "odt", false], ["/source.docx", "odt", true]] as const) {
    const files = new Map([[input, fixture], ["/source.odt", previous]]), args = ["--convert-to", format, input];
    const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(files.get("/source.odt"), previous);
    assert.ok(result.stderr.includes(sync ? "asynchronous" : "no export filter"));
  }
});

it("streams large ODT output in bounded chunks and cancels before publication", async () => {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>${"café &amp; ".repeat(5000)}</w:t></w:r></w:p><w:p><w:r><w:t>next</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
  for (const cancel of [false, true]) {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled during read");
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
    let chunks = 0;
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "read" && cancel) return async (...args: Parameters<typeof fs.read>) => {const bytes = await target.read(...args); controller.abort(failure); return bytes;};
      if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => {
        assert.equal(cancel, false);
        return target.publish!(parent, name, (async function* () {for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    const result = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    if (cancel) {await assert.rejects(result, error => error === failure); assert.deepEqual(await readFuseFile(fs, "/source.odt"), encode("previous"));}
    else {assert.equal((await result).exitCode, 0); assert.ok(chunks > 1); inspect(await readFuseFile(fs, "/source.odt"));}
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  }
});

for (const mode of modes) it(`preserves DOCX minimum line height in ODT (${mode})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:line="600" w:lineRule="atLeast"/></w:pPr><w:r><w:t>First</w:t><w:br/><w:t>Second</w:t></w:r></w:p></w:body></w:document>')});
  const result = await convert(mode, input);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  assert.ok(content.some(node => attr(node, "line-height-at-least") === "30pt" && attr(node, "line-height") === undefined));
});

for (const mode of modes) it(`preserves source font names through defaults, styles, themes and mixed runs (${mode})`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Default</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Derived"/></w:pPr><w:r><w:t>Paragraph</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Character"/></w:rPr><w:t>Character</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr><w:t>Direct</w:t></w:r><w:r><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/></w:rPr><w:t>Theme</w:t></w:r></w:p></w:body></w:document>'),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:styleId="Base" w:type="paragraph"><w:rPr><w:rFonts w:ascii="Cambria"/></w:rPr></w:style><w:style w:styleId="Derived" w:type="paragraph"><w:basedOn w:val="Base"/></w:style><w:style w:styleId="Character" w:type="character"><w:rPr><w:rFonts w:ascii="Calibri"/></w:rPr></w:style></w:styles>'),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "word/theme/theme1.xml": encode('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme><a:minorFont><a:latin typeface="Cambria"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>')
  });
  const result = await convert(mode, input);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content, styles} = inspect(result.output);
  const families = content.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(node => {
    const style = content.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!;
    return attr(style.children.find(child => child.localName === "text-properties")!, "font-family");
  });
  assert.deepEqual(families, ["Calibri", "Cambria", undefined, "Arial", "Cambria"]);
  const character = styles.find(node => node.localName === "style" && attr(node, "display-name") === "Character")!;
  assert.equal(attr(character.children[0]!, "font-family"), "Calibri");
  assert.ok(content.some(node => node.localName === "span" && attr(node, "style-name") === attr(character, "name") && paragraphText(node) === "Character"));
});

for (const [name, family] of [["docx-font-calibri", "Calibri"], ["cambria-font", "Cambria"], ["docx-font-arial", "Arial"]]) it(`preserves the supplied ${family} document family`, async () => {
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-fonts/${name}.docx`, import.meta.url)));
  const result = await convert("command", source);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  const families = content.filter(node => node.localName === "text-properties").map(node => attr(node, "font-family")).filter(Boolean);
  assert.ok(families.length);
  assert.deepEqual([...new Set(families)], [family]);
});

// Recorded @matbee/libreoffice-converter 2.7.2 exports center/right/left
// independently of the 240pt table width in these supplied 4x2 documents.
for (const [mode, name, alignment] of [
  ["async", "table-center", "center"], ["async", "table-right", "right"], ["async", "plain", "left"],
  ["file", "table-center", "center"], ["command", "table-right", "right"]
] as const) it(`preserves whole-table ${alignment} alignment and geometry in ODT (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-table-alignment/${name}.docx`, import.meta.url)));
  const result = await convert(mode, input);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  const table = content.find(node => node.localName === "table")!;
  const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(table, "style-name"))!;
  const properties = style.children.find(node => node.localName === "table-properties")!;
  assert.equal(attr(properties, "align"), alignment);
  assert.equal(attr(properties, "width"), "240pt");
  assert.equal(attr(properties, "border-model"), "collapsing");
  assert.deepEqual(content.filter(node => node.localName === "table-column-properties").map(node => attr(node, "column-width")), ["120pt", "119.95pt"]);
  assert.deepEqual(content.filter(node => node.localName === "table-row").map(row => row.children.map(cell => [...elements(cell)].map(node => node.text).join(""))), [
    ["R1C1", "R1C2"], ["R2C1", "R2C2"], ["R3C1", "R3C2"], ["R4C1", "R4C2"]
  ]);
  assert.equal(content.filter(node => node.localName === "table-row-properties").length, 0);
  for (const properties of content.filter(node => node.localName === "table-cell-properties")) {
    for (const side of ["top", "right", "bottom", "left"]) assert.equal(attr(properties, `padding-${side}`), "0pt");
  }
  for (const style of content.filter(node => node.localName === "style")) {
    const properties = style.children.find(node => node.localName === "text-properties");
    if (!properties) continue;
    assert.equal(attr(properties, "font-family"), "Times New Roman");
    assert.equal(attr(properties, "font-size"), attr(style, "family") === "paragraph" ? "11pt" : "12pt");
  }
});

// Recorded LibreOffice WASM 2.7.2 exports fo:text-align="center"/"end"
// for these supplied cell fixtures while keeping the table left aligned.
for (const [mode, name, alignment] of [
  ["async", "cell-center", "center"], ["async", "cell-right", "end"],
  ["file", "cell-right", "end"], ["command", "cell-center", "center"]
] as const) it(`preserves table-cell paragraph ${alignment} alignment in ODT (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-alignment/${name}.docx`, import.meta.url)));
  const result = await convert(mode, input);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  const cells = content.filter(node => node.localName === "table-cell");
  assert.equal(cells.length, 8);
  for (const [index, cell] of cells.entries()) {
    assert.deepEqual(cell.children.map(node => node.localName), ["p"]);
    const paragraph = cell.children[0]!;
    assert.equal(paragraphText(paragraph), `R${Math.floor(index / 2) + 1}C${index % 2 + 1}`);
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
    assert.ok(style, "cell paragraph has its own style");
    assert.equal(attr(style.children.find(node => node.localName === "paragraph-properties")!, "text-align"), alignment);
  }
  assert.ok(content.some(node => node.localName === "table-properties" && attr(node, "align") === "left" && attr(node, "width") === "240pt"));
  assert.deepEqual(content.filter(node => node.localName === "table-column-properties").map(node => attr(node, "column-width")), ["120pt", "119.95pt"]);
  for (const properties of content.filter(node => node.localName === "table-cell-properties")) {
    for (const side of ["top", "right", "bottom", "left"]) assert.equal(attr(properties, `padding-${side}`), "0pt");
  }
  for (const style of content.filter(node => node.localName === "style")) {
    const properties = style.children.find(node => node.localName === "text-properties");
    if (!properties) continue;
    assert.equal(attr(properties, "font-family"), "Times New Roman");
    assert.equal(attr(properties, "font-size"), attr(style, "family") === "paragraph" ? "11pt" : "12pt");
  }
});

it("keeps independent cell paragraph alignment, including empty paragraphs and the left baseline", async () => {
  const alignments = ["center", "right", "both", "left", undefined] as const;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>${alignments.map((alignment, index) => `<w:p>${alignment ? `<w:pPr><w:jc w:val="${alignment}"/></w:pPr>` : ""}${index === 1 ? "" : `<w:r><w:t>Paragraph ${index}</w:t></w:r>`}</w:p>`).join("")}</w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const result = await convert("async", input);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output);
  const paragraphs = content.find(node => node.localName === "table-cell")!.children;
  assert.deepEqual(paragraphs.map(paragraphText), ["Paragraph 0", "", "Paragraph 2", "Paragraph 3", "Paragraph 4"]);
  assert.deepEqual(paragraphs.map(paragraph => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
    assert.ok(style, "cell paragraph has its own style");
    return attr(style.children.find(node => node.localName === "paragraph-properties")!, "text-align");
  }), ["center", "end", "justify", "start", "start"]);
});

// Recorded LibreOffice WASM 2.7.2 output has a two-row span at A1 and
// an empty covered cell at A2. The plain control has eight ordinary cells.
for (const [mode, name] of [["async", "merged"], ["async", "plain"], ["file", "merged"], ["command", "merged"]] as const) it(`preserves supplied vertical table merges in ODT (${mode}, ${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(name === "plain" ? "./fixtures/docx-odt-table-alignment/plain.docx" : "./fixtures/docx-odt-vertical-merge/merged.docx", import.meta.url)));
  const result = await convert(mode, input);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output), merged = name === "merged";
  const rows = content.filter(node => node.localName === "table-row");
  assert.deepEqual(rows.map(row => row.children.map(cell => cell.localName)), [
    ["table-cell", "table-cell"], [merged ? "covered-table-cell" : "table-cell", "table-cell"],
    ["table-cell", "table-cell"], ["table-cell", "table-cell"]
  ]);
  assert.deepEqual(rows.map(row => row.children.map(cell => attr(cell, "number-rows-spanned"))), [
    [merged ? "2" : undefined, undefined], [undefined, undefined], [undefined, undefined], [undefined, undefined]
  ]);
  assert.deepEqual(rows.map(row => row.children.map(paragraphText)), [
    ["R1C1", "R1C2"], [merged ? "" : "R2C1", "R2C2"], ["R3C1", "R3C2"], ["R4C1", "R4C2"]
  ]);
  if (merged) assert.equal(rows[1]!.children[0]!.children.length, 0);
  assert.ok(content.some(node => node.localName === "table-properties" && attr(node, "width") === "240pt" && attr(node, "align") === "left"));
  assert.deepEqual(content.filter(node => node.localName === "table-column-properties").map(node => attr(node, "column-width")), ["120pt", "119.95pt"]);
  for (const properties of content.filter(node => node.localName === "table-cell-properties")) {
    for (const side of ["top", "right", "bottom", "left"]) assert.equal(attr(properties, `padding-${side}`), "0pt");
  }
  for (const style of content.filter(node => node.localName === "style")) {
    const properties = style.children.find(node => node.localName === "text-properties");
    if (!properties) continue;
    assert.equal(attr(properties, "font-family"), "Times New Roman");
    assert.equal(attr(properties, "font-size"), attr(style, "family") === "paragraph" ? "11pt" : "12pt");
  }
});

it("keeps horizontal coverage and following cells positioned across a three-row vertical merge", async () => {
  const cell = (label: string, merge = "", span = 1) => `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/>${merge}</w:tcPr><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${label}</w:t></w:r></w:p></w:tc>`;
  const source = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblBorders><w:insideV w:val="single" w:sz="8" w:color="123456"/><w:right w:val="double" w:sz="16" w:color="654321"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="1440"/><w:gridCol w:w="1440"/></w:tblGrid>
    <w:tr>${cell("MERGED", '<w:vMerge w:val="restart"/>', 2)}${cell("TOP")}</w:tr>
    <w:tr>${cell("", '<w:vMerge/>', 2)}${cell("MIDDLE")}</w:tr>
    <w:tr>${cell("", '<w:vMerge w:val="continue"/>', 2)}${cell("BOTTOM")}</w:tr>
    <w:tr>${cell("LEFT")}${cell("CENTER")}${cell("RIGHT")}</w:tr>
    </w:tbl></w:body></w:document>`)});
  const result = await convert("async", source);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output), rows = content.filter(node => node.localName === "table-row");
  assert.deepEqual(rows.map(row => row.children.map(cell => cell.localName)), [
    ["table-cell", "covered-table-cell", "table-cell"],
    ["covered-table-cell", "covered-table-cell", "table-cell"],
    ["covered-table-cell", "covered-table-cell", "table-cell"],
    ["table-cell", "table-cell", "table-cell"]
  ]);
  assert.equal(attr(rows[0]!.children[0]!, "number-rows-spanned"), "3");
  assert.equal(attr(rows[0]!.children[0]!, "number-columns-spanned"), "2");
  assert.deepEqual(rows.map(row => row.children.map(paragraphText)), [
    ["MERGED", "", "TOP"], ["", "", "MIDDLE"], ["", "", "BOTTOM"], ["LEFT", "CENTER", "RIGHT"]
  ]);
  for (const cell of content.filter(node => node.localName === "covered-table-cell")) assert.equal(cell.children.length, 0);
  for (const row of rows) {
    const cell = row.children[2]!;
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(cell, "style-name"))!;
    assert.equal(attr(style.children[0]!, "border-left"), "1pt solid #123456");
    assert.equal(attr(style.children[0]!, "border-right"), "6pt double #654321");
  }
  assert.equal(content.filter(node => attr(node, "font-weight") === "bold").length, 7);
  assert.equal(content.filter(node => attr(node, "text-align") === "end").length, 7);
});

it("does not join orphaned, interrupted or differently sized vertical merge continuations", async () => {
  const cells = [
    ['<w:vMerge/>', ""], ['<w:vMerge w:val="restart"/>', ""], ["", ""], ['<w:vMerge/>', ""],
    ['<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>'], ['<w:vMerge/>', ""], ['<w:vMerge/>', ""]
  ];
  const source = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="1440"/></w:tblGrid>${cells.map((row, r) => `<w:tr>${row.map((properties, c) => `<w:tc><w:tcPr>${properties}</w:tcPr><w:p><w:r><w:t>R${r}C${c}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl></w:body></w:document>`)});
  const result = await convert("async", source);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content} = inspect(result.output), rows = content.filter(node => node.localName === "table-row");
  assert.equal(content.filter(node => attr(node, "number-rows-spanned")).length, 0);
  assert.equal(content.filter(node => node.localName === "covered-table-cell").length, 1, "only the horizontal span is covered");
  assert.deepEqual(rows.map(row => row.children.filter(cell => cell.localName === "table-cell").map(paragraphText)), cells.map((row, r) => row.map((_, c) => `R${r}C${c}`)));
});
