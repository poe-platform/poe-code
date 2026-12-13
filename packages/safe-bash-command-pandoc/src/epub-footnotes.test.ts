import "safe-bash-docx-engine";
import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {SaxesParser} from "saxes";
import {readZipArchiveEntries, createStoredZipArchive} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const encode = (text: string) => new TextEncoder().encode(text);
const source = readFileSync(new URL("./fixtures/footnote-provisional.docx", import.meta.url));

function wordNotes(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const inspect = (part: string) => {
    const tags: {name: string; attrs: Record<string, string>}[] = [];
    let text = "", inText = false;
    const parser = new SaxesParser({xmlns: true});
    parser.on("opentag", tag => {
      tags.push({name: tag.local, attrs: Object.fromEntries(Object.values(tag.attributes).map(a => [a.local, a.value]))});
      inText = tag.local === "t";
    });
    parser.on("closetag", () => {inText = false;});
    parser.on("text", value => {if (inText) text += value;});
    parser.write(new TextDecoder().decode(parts.get(part))).close();
    return {tags, text};
  };
  const body = inspect("word/document.xml");
  expect(parts.has("word/footnotes.xml")).toBe(true);
  const notes = inspect("word/footnotes.xml");
  const refs = body.tags.filter(t => t.name === "footnoteReference").map(t => t.attrs.id);
  expect(refs).toHaveLength(1);
  expect(notes.tags.filter(t => t.name === "footnote" && t.attrs.id === refs[0])).toHaveLength(1);
  return {body: body.text, note: notes.text};
}

it.each([false, true])("preserves a real DOCX footnote through EPUB (command=%s)", async command => {
  expect(wordNotes(source)).toEqual({body: "The result is provisional.", note: "Verified on 11 December 2026."});
  let epub: Uint8Array, docx: Uint8Array;
  if (command) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", source);
    for (const [input, output] of [["input.docx", "book.epub"], ["book.epub", "output.docx"]]) {
      const result = await createPandocCommand().execute({
        command: "pandoc", args: [input!, "-o", output!], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: {async write() {}}, stderr: {async write() {}}
      });
      expect(result.exitCode).toBe(0);
    }
    epub = await readFuseFile(fs, "/book.epub");
    docx = await readFuseFile(fs, "/output.docx");
    expect(source.equals(await readFuseFile(fs, "/input.docx"))).toBe(true);
    expect(await readFuseDirectory(fs, "/")).toHaveLength(3);
  } else {
    const written = await convert([{bytes: source}], {from: "docx", to: "epub"}, {});
    if (written.kind !== "binary") throw new Error("Expected EPUB");
    epub = written.bytes;
    const result = await convert([{bytes: epub}], {from: "epub", to: "docx"}, {});
    if (result.kind !== "binary") throw new Error("Expected DOCX");
    docx = result.bytes;
  }
  expect(wordNotes(docx)).toEqual({...wordNotes(source), body: "UntitledThe result is provisional."});
  const chapter = new TextDecoder().decode(readZipArchiveEntries(epub).get("EPUB/chapter-1.xhtml"));
  const tags: {name: string; attrs: Record<string, string>}[] = [];
  const parser = new SaxesParser({xmlns: true});
  parser.on("opentag", tag => tags.push({name: tag.local, attrs: Object.fromEntries(Object.values(tag.attributes).map(a => [a.name, a.value]))}));
  parser.write(chapter).close();
  const reference = tags.find(t => t.attrs["epub:type"] === "noteref")!;
  const note = tags.find(t => t.attrs["epub:type"] === "footnote")!;
  expect(reference).toMatchObject({name: "a", attrs: {role: "doc-noteref"}});
  expect(note).toMatchObject({name: "aside", attrs: {role: "doc-footnote"}});
  expect(reference.attrs.href).toBe(`#${note.attrs.id}`);
  expect(tags.find(t => t.attrs.role === "doc-backlink")?.attrs.href).toBe(`#${reference.attrs.id}`);
});

function control(backlink: boolean) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    mimetype: "application/epub+zip",
    "META-INF/container.xml": '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    "package.opf": '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Control</dc:title></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>',
    "chapter.xhtml": '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><p>The result is provisional.<a id="reference" epub:type="noteref" href="#note">1</a></p><aside epub:type="footnote" id="note"><p>Verified on 11 December 2026.' + (backlink ? '<a role="doc-backlink" href="#reference">↩</a>' : '') + '</p></aside></body></html>'
  }).map(([name, text]) => [name, encode(text)])));
}

it.each([false, true])("reads independently authored EPUB aside notes (backlink=%s)", async backlink => {
  const result = await convert([{bytes: control(backlink)}], {from: "epub", to: "docx"}, {});
  if (result.kind !== "binary") throw new Error("Expected DOCX");
  expect(wordNotes(result.bytes)).toEqual({body: "ControlThe result is provisional.", note: "Verified on 11 December 2026."});
});

it("keeps retained EPUB note output identical to buffered output without navigation text", async () => {
  const fs = createMemoryFuseFileSystem();
  let text = "";
  const input = [{bytes: control(true)}];
  await convertToOutput(input, {from: "epub", to: "json"}, {
    workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {},
    output: {async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
  });
  const expected = await convert(input, {from: "epub", to: "json"}, {});
  expect(expected).toMatchObject({kind: "text", text});
  expect(text).toContain('"t":"Note"');
  expect(text).not.toContain("↩");
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(["limit", "cancel"])("preserves source and existing output on %s during note conversion", async mode => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", source);
  const original = encode("Keep the existing publication");
  await writeFuseFile(fs, "/output.epub", original);
  const read = fs.read.bind(fs);
  const spy = vi.spyOn(fs, "read").mockImplementationOnce(async (...args) => {
    const bytes = await read(...args);
    if (mode === "cancel") controller.abort();
    return bytes;
  });
  try {
    const execution = createPandocCommand({limits: mode === "limit" ? {outputBytes: 100} : {}}).execute({
      command: "pandoc", args: ["input.docx", "-o", "output.epub"], cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (mode === "cancel") await expect(execution).rejects.toMatchObject({name: "AbortError"});
    else expect((await execution).exitCode).toBe(7);
  } finally {spy.mockRestore();}
  expect(source.equals(await readFuseFile(fs, "/input.docx"))).toBe(true);
  expect(await readFuseFile(fs, "/output.epub")).toEqual(original);
  expect(await readFuseDirectory(fs, "/")).toHaveLength(2);
});

it.each([false, true])("preserves ordinary backlinks outside note definitions (retained=%s)", async retained => {
  const parts = readZipArchiveEntries(control(true));
  const chapter = new TextDecoder().decode(parts.get("chapter.xhtml"));
  parts.set("chapter.xhtml", encode(chapter.replace("</body>", '<p><a role="doc-backlink" href="#reference">Return</a></p></body>')));
  const input = [{bytes: createStoredZipArchive(Object.fromEntries(parts))}];
  let text = "";
  if (retained) {
    await convertToOutput(input, {from: "epub", to: "json"}, {
      workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/"},
      output: {async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
  } else {
    const result = await convert(input, {from: "epub", to: "json"}, {});
    if (result.kind !== "text") throw new Error("Expected JSON");
    text = result.text;
  }
  expect(text).toContain('"c":"Return"');
  expect(text).not.toContain("↩");
});
