import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Named ranges and offsets recorded from LibreOffice WASM 2.7.2.
for (const kind of ["footnote", "endnote"]) for (const variant of ["only", "linked", "plain"]) it(`retains ${kind} bookmark ${variant}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-note-bookmarks/note-bookmark-${kind}-${variant}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const note = nodes.find(node => node.localName === "note-body")!;
  let offset = 0;
  const marks: unknown[] = [];
  function visit(node: XmlElement) {
    if (node.localName.startsWith("bookmark")) marks.push([node.localName, attr(node, "name"), offset]);
    if (["s", "tab", "line-break"].includes(node.localName)) {offset += text(node).length; return;}
    for (const part of node.content) {
      if (part.kind === "element") visit(part);
      else if (part.kind === "text") offset += part.text.length;
    }
  }
  visit(note);
  assert.deepEqual(marks, variant === "plain" ? [] : [["bookmark-start", "NoteTarget", 7], ["bookmark-end", "NoteTarget", 18]]);
  assert.deepEqual(nodes.filter(node => node.localName === "a").map(node => attr(node, "href")), variant === "linked" ? ["#NoteTarget"] : []);
  assert.deepEqual(input, original);
});
for (const mode of ["success", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds note bookmark ODT I/O and cleans up on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-note-bookmarks/note-bookmark-footnote-linked.docx", import.meta.url)));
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
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/source.odt"));
    assert.equal(["content.xml", "styles.xml"].flatMap(part => [...elements(parseXml(decode(parts.get(part))))]).filter(node => node.localName === "bookmark-start").length, 1);
  } else {
    await assert.rejects(operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
  if (mode === "storage" || mode === "success") assert.ok(created > 0);
  assert.equal(closed, created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

for (const kind of ["footnote", "endnote"]) it(`retains ${kind} Unicode, cross-paragraph and collapsed ranges`, async () => {
  const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run("éΩ ")}<w:bookmarkStart w:id="0" w:name="跨段"/>${run("first")}</w:p><w:p>${run("last")}<w:bookmarkEnd w:id="0"/><w:bookmarkStart w:id="1" w:name="Point"/><w:bookmarkEnd w:id="1"/></w:p><w:p><w:bookmarkStart w:id="2" w:name="Empty"/><w:bookmarkEnd w:id="2"/></w:p></w:${kind}></w:${kind}s>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  const note = nodes.find(node => node.localName === "note-body")!;
  assert.deepEqual(note.children.map(paragraph => [text(paragraph), [...elements(paragraph)].filter(node => node.localName.startsWith("bookmark")).map(node => [node.localName, attr(node, "name")])]), [
    ["éΩ first", [["bookmark-start", "跨段"]]],
    ["last", [["bookmark-end", "跨段"], ["bookmark", "Point"]]],
    ["", [["bookmark", "Empty"]]]
  ]);
});
