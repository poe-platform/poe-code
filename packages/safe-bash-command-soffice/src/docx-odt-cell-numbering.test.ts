import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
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
  if (node.localName === "tab") return "\t";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-numbering/${name}.docx`, import.meta.url)));
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const common = styles.find(node => node.localName === "styles")!.children;
  for (const level of content.filter(node => node.localName.startsWith("list-level-style-"))) {
    assert.equal(common.filter(node => attr(node, "name") === attr(level, "style-name")).length, 1);
    assert.ok(!content.some(node => attr(node, "name") === attr(level, "style-name")), "marker styles are named, not automatic");
  }
  return content;
}
function verify(output: Uint8Array, format = "decimal", start = 27) {
  const content = inspect(output), cell = content.find(node => node.localName === "table-cell")!;
  assert.deepEqual(cell.children.map(node => node.localName), ["list"]);
  const list = cell.children[0]!;
  assert.deepEqual(list.children.map(node => node.localName), ["list-item", "list-item", "list-item"]);
  assert.deepEqual(list.children.map(text), ["Item 1", "Item 2", "Item 3"]);
  const definition = content.find(node => node.localName === "list-style" && attr(node, "name") === attr(list, "style-name"))!.children[0]!;
  if (format === "decimal" || format === "upperLetter") {
    assert.equal(attr(definition, "num-format"), format === "decimal" ? "1" : "A");
    assert.equal(attr(definition, "num-suffix"), ".");
    assert.equal(attr(list.children[0]!, "start-value") ?? attr(definition, "start-value"), String(start));
    if (format === "upperLetter") assert.equal(attr(definition, "num-letter-sync"), "true");
  } else {
    assert.equal(definition.localName, "list-level-style-bullet");
    assert.equal(attr(definition, "bullet-char"), format);
    assert.equal(attr(definition, "level"), "1");
    assert.ok(!content.some(node => attr(node, "start-value") || attr(node, "continue-list")));
    const alignment = [...elements(definition)].find(node => node.localName === "list-level-label-alignment")!;
    assert.equal(attr(alignment, "label-followed-by"), "space");
    assert.equal(attr(alignment, "margin-left"), "36pt");
    assert.equal(attr(alignment, "text-indent"), "-18pt");
    const styles = [...elements(parseXml(decode(readZipArchiveEntries(output).get("styles.xml"))))];
    const marker = styles.find(node => attr(node, "name") === attr(definition, "style-name"))!.children[0]!;
    assert.equal(attr(marker, "font-family"), "Arial");
    assert.equal(attr(marker, "font-size"), undefined, "implicit bullet size inherits from the item text");
  }
  const column = content.find(node => node.localName === "table-column-properties")!;
  assert.equal(attr(column, "column-width"), "240pt");
  const cellStyle = content.find(node => node.localName === "style" && attr(node, "name") === attr(cell, "style-name"))!;
  for (const side of ["left", "right", "top", "bottom"]) assert.equal(attr(cellStyle.children[0]!, `padding-${side}`), "0pt");
}
// Recorded LibreOffice WASM 2.7.2 controls: decimal and repeated-letter numbering
// at starts 1/27/100. With the existing document-default tab export, all seven
// current/reference ODT rereads have identical glyph positions and 144dpi pixels.
for (const format of ["decimal", "upperLetter"]) for (const start of [1, 27, 100]) it(`preserves editable cell ${format} numbering starting at ${start}`, async () => {
  const source = input(`${format}-${start}`), original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, format, start);
  assert.deepEqual(files.get("/source.docx"), original);
});
// Recorded LibreOffice WASM 2.7.2 controls preserve U+2022, U+25CB and U+25A0.
// All four current/reference ODT rereads match glyph positions and 144dpi pixels.
for (const [name, bullet] of [["disc", "•"], ["circle", "○"], ["square", "■"]] as const) it(`preserves editable cell ${name} bullets`, async () => {
  const source = input(`bullet-${name}`), original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, bullet);
  assert.deepEqual(files.get("/source.docx"), original);
});
for (const name of ["number-control", "bullet-control"]) it(`keeps the unlisted cell ${name} as ordinary paragraphs`, async () => {
  const source = input(name), original = source.slice(), files = new Map([["/source.docx", source]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/source.docx"], files)).exitCode, 0);
  const content = inspect(files.get("/source.odt")!);
  assert.deepEqual(content.find(node => node.localName === "table-cell")!.children.map(node => node.localName), ["p", "p", "p"]);
  assert.ok(!content.some(node => node.localName === "list"));
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Item 1", "Item 2", "Item 3"]);
  assert.deepEqual(files.get("/source.docx"), original);
});
for (const [name, format] of [["decimal-27", "decimal"], ["bullet-circle", "○"]] as const) for (const route of ["file", "command"] as const) it(`preserves cell ${name} through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), source = input(name);
  await writeFuseFile(fs, "/source.docx", source);
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    verify(await readFuseFile(fs, "/source.odt"), format);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds cell list ODT I/O and preserves output atomically on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  const sourceInput = input("bullet-square");
  const source = mode === "storage" || mode === "success" ? createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(sourceInput)), "word/padding.bin": new Uint8Array(9 * 1024 * 1024)}) : sourceInput;
  await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", saved);
  const handles = new Set<unknown>();
  let created = 0, closed = 0, chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof fs.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); created++; handles.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof fs.release>) => {
      if (handles.delete(args[1])) closed++;
      return target.release(...args);
    };
    if (key === "read") return async (...args: Parameters<typeof fs.read>) => {assert.ok(args[3] <= 16384); return target.read(...args);};
    if (key === "write") return async (...args: Parameters<NonNullable<typeof fs.write>>) => {
      assert.ok(args[3].length <= 16384);
      if (mode === "storage") throw failure;
      return target.write!(...args);
    };
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => {
      if (mode === "publish") throw failure;
      return target.publish!(parent, name, (async function* () {
        for await (const bytes of source) {
          chunks++; assert.ok(bytes.length <= 16384);
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
      })(), options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  const operation = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
  });
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.ok(chunks > 0);
    verify(await readFuseFile(fs, "/source.odt"), "■");
  } else {
    await assert.rejects(operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
  if (mode === "storage" || mode === "success") assert.ok(created > 0);
  assert.equal(closed, created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  await fs.destroy();
});

it("keeps cell boundaries, adjacent paragraphs, nested restarts and body continuation", async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraph = (label: string, level?: number, id = 1) => `<w:p><w:pPr>${level === undefined ? "" : `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`}</w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${paragraph("Body before", 0)}<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>${paragraph("Before")}${paragraph("First", 0)}${paragraph("Nested", 1)}${paragraph("Second", 0)}${paragraph("Nested restart", 1)}${paragraph("Between")}${paragraph("Continued", 0)}${paragraph("After")}</w:tc><w:tc>${paragraph("Next cell", 0)}${paragraph("Override", 0, 2)}${paragraph("Bullet", 0, 3)}${paragraph("Between bullets")}${paragraph("Bullet again", 0, 3)}${paragraph("Bullet after")}</w:tc></w:tr></w:tbl>${paragraph("Body after", 0)}</w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="27"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:b/><w:i/><w:sz w:val="28"/><w:color w:val="204080"/><w:rFonts w:ascii="Courier New"/></w:rPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="3"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="(%2)"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:rPr><w:sz w:val="32"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/></w:num></w:numbering>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = inspect(files.get("/source.odt")!), body = content.find(node => node.localName === "text")!;
  assert.deepEqual(body.children.map(node => node.localName), ["list", "table", "list"]);
  const cells = content.filter(node => node.localName === "table-cell"), first = cells[0]!, second = cells[1]!;
  assert.deepEqual(first.children.map(node => node.localName), ["p", "list", "p", "list", "p"]);
  assert.deepEqual(second.children.map(node => node.localName), ["list", "list", "p", "list", "p"]);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Body before", "Before", "First", "Nested", "Second", "Nested restart", "Between", "Continued", "After", "Next cell", "Override", "Bullet", "Between bullets", "Bullet again", "Bullet after", "Body after"]);
  const cellList = first.children[1]!, nested = cellList.children.map(item => item.children.find(node => node.localName === "list")!);
  assert.equal(attr(cellList, "continue-list"), attr(body.children[0]!, "id"));
  assert.equal(attr(first.children[3]!, "continue-list"), attr(cellList, "id"));
  assert.equal(attr(second.children[0]!, "continue-list"), attr(first.children[3]!, "id"));
  assert.equal(attr(body.children[2]!, "continue-list"), attr(second.children[0]!, "id"));
  for (const child of nested) assert.equal(attr(child.children[0]!, "start-value"), "3");
  assert.equal(attr(second.children[0]!.children[1]!, "start-value"), "7");
  for (const index of [1, 3]) assert.equal(attr(second.children[index]!, "continue-list"), undefined);
  const bullet = content.find(node => node.localName === "list-level-style-bullet")!;
  assert.equal(attr(bullet, "bullet-char"), "•");
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const bulletMarker = styles.find(node => node.localName === "style" && attr(node, "name") === attr(bullet, "style-name"))!.children[0]!;
  assert.equal(attr(bulletMarker, "font-size"), "16pt", "explicit bullet sizes override the item text");
  const definition = content.find(node => node.localName === "list-style" && attr(node, "name") === attr(cellList, "style-name"))!.children[0]!;
  const marker = styles.find(node => node.localName === "style" && attr(node, "name") === attr(definition, "style-name"))!.children[0]!;
  assert.equal(attr(marker, "font-weight"), "bold");
  assert.equal(attr(marker, "font-style"), "italic");
  assert.equal(attr(marker, "font-size"), "14pt");
  assert.equal(attr(marker, "font-family"), "Courier New", "editable labels retain the authored font family");
  assert.equal(attr(marker, "color"), "#204080");
});
