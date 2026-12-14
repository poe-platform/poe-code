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
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  for (const entry of elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))) {
    const path = attr(entry, "full-path");
    if (path && path !== "/") assert.ok(parts.has(path), path);
  }
  for (const node of content) {
    const name = attr(node, "style-name");
    if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
  }
  return content.filter(node => node.localName === "p" || node.localName === "h").map(paragraph => {
    let text = "";
    const marks: {tag: string; name: string | undefined; offset: number}[] = [];
    function visit(node: XmlElement) {
      if (node.localName.startsWith("bookmark")) {
        assert.equal(node.namespace, "urn:oasis:names:tc:opendocument:xmlns:text:1.0");
        assert.equal(node.attributes.find(attribute => attribute.localName === "name")?.namespace, node.namespace);
        marks.push({tag: node.localName, name: attr(node, "name"), offset: text.length});
      }
      if (node.localName === "s") text += " ".repeat(Number(attr(node, "c") ?? 1));
      if (node.localName === "tab") text += "\t";
      if (node.localName === "line-break") text += "\n";
      for (const part of node.content) {
        if (part.kind === "element") visit(part);
        else if (part.kind === "text") text += part.text;
      }
    }
    visit(paragraph);
    return {text, marks};
  });
}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-bookmarks/${name}.docx`, import.meta.url)));
// Recorded from @matbee/libreoffice-converter 2.7.2; no reference runtime in tests.
const expected = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-bookmarks/wasm.json", import.meta.url), "utf8"));
for (const name of ["range", "point", "two"]) it(`preserves the recorded ${name} bookmark destinations`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), expected[name]);
  assert.deepEqual(input, original);
});
for (const route of ["file", "command"] as const) it(`preserves bookmarks through the ${route} path`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("two"), original = input.slice();
  await writeFuseFile(fs, "/source.docx", input);
  await writeFuseFile(fs, "/source.odt", encode("previous"));
  const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")), expected.two);
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const start = (id: number, name: string) => `<w:bookmarkStart w:id="${id}" w:name="${name}"/>`;
const end = (id: number) => `<w:bookmarkEnd w:id="${id}"/>`;
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}
it("keeps exact Unicode positions, overlapping ranges, empty paragraphs and table destinations", async () => {
  const input = document(`<w:p>${run("é😀  ")}${start(1, "A&amp;é")}${start(2, "B")}${run("TARGET")}${end(1)}${run(" tail")}</w:p>` +
    `<w:p>${run("next")}${end(2)}${start(3, "AtEnd")}${end(3)}</w:p>` +
    `<w:p>${start(4, "Empty")}${end(4)}</w:p>` +
    `<w:tbl><w:tr><w:tc><w:p>${run("cell ")}${start(5, "Cell")}${run("inside")}</w:p><w:p>${run("end")}${end(5)}</w:p></w:tc></w:tr></w:tbl>`);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [
    {text: "é😀  TARGET tail", marks: [{tag: "bookmark-start", name: "A&é", offset: 5}, {tag: "bookmark-start", name: "B", offset: 5}, {tag: "bookmark-end", name: "A&é", offset: 11}]},
    {text: "next", marks: [{tag: "bookmark-end", name: "B", offset: 4}, {tag: "bookmark", name: "AtEnd", offset: 4}]},
    {text: "", marks: [{tag: "bookmark", name: "Empty", offset: 0}]},
    {text: "cell inside", marks: [{tag: "bookmark-start", name: "Cell", offset: 5}]},
    {text: "end", marks: [{tag: "bookmark-end", name: "Cell", offset: 3}]}
  ]);
});
it("streams long names and text across chunk boundaries without moving endpoints", async () => {
  const name = "目é".repeat(5000) + '&"<>', label = "é😀 ".repeat(5000);
  const escaped = name.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const input = document(`<w:p>${run(label)}${start(1, escaped)}${run("TARGET")}${end(1)}${start(2, "Final")}${end(2)}</w:p>`);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: label + "TARGET", marks: [
    {tag: "bookmark-start", name, offset: label.length}, {tag: "bookmark-end", name, offset: label.length + 6}, {tag: "bookmark", name: "Final", offset: label.length + 6}
  ]}]);
});

it("preserves range endpoints across an explicit page break", async () => {
  const input = document(`<w:p>${start(1, "Pages")}${run("first")}<w:r><w:br w:type="page"/></w:r>${run("second")}${end(1)}</w:p>`);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [
    {text: "first", marks: [{tag: "bookmark-start", name: "Pages", offset: 0}]},
    {text: "second", marks: [{tag: "bookmark-end", name: "Pages", offset: 6}]}
  ]);
});

for (const mode of ["success", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds bookmark output and cleans up on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  const input = document(`<w:p>${start(1, "Destination")}${run("TARGET")}${end(1)}</w:p>`);
  const source = mode === "storage" || mode === "success" ? createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(input)), "word/padding.bin": new Uint8Array(9 * 1024 * 1024)}) : input;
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
    if (key === "write" && mode === "storage") return async () => {throw failure;};
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, stream: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => {
      if (mode === "publish") throw failure;
      return target.publish!(parent, name, (async function* () {
        for await (const bytes of stream) {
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
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")), [{text: "TARGET", marks: [
      {tag: "bookmark-start", name: "Destination", offset: 0}, {tag: "bookmark-end", name: "Destination", offset: 6}
    ]}]);
  } else {
    await assert.rejects(operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
  if (mode === "storage" || mode === "success") assert.ok(created > 0);
  assert.equal(closed, created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});
it("keeps list destinations after generated labels and preserves surrounding run styles and external links", async () => {
  const source = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>' +
      `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${start(1, "Listed")}<w:r><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:t>TARGET</w:t></w:r>${end(1)}<w:hyperlink r:id="link">${run("external")}</w:hyperlink></w:p></w:body></w:document>`),
    "word/numbering.xml": encode('<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="27"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="tab"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.test/"/></Relationships>')
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  assert.deepEqual(inspect(output), [{text: "TARGETexternal", marks: [
    {tag: "bookmark-start", name: "Listed", offset: 0}, {tag: "bookmark-end", name: "Listed", offset: 6}
  ]}]);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  assert.ok(nodes.some(node => node.localName === "list"));
  const span = nodes.find(node => node.localName === "span" && node.content.some(part => part.kind === "text" && part.text === "TARGET"))!;
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
  assert.equal(attr(style.children[0]!, "font-weight"), "bold");
  assert.equal(attr(style.children[0]!, "color"), "#123456");
  assert.deepEqual(nodes.filter(node => node.localName === "a").map(node => attr(node, "href")), ["https://example.test/"]);
});
