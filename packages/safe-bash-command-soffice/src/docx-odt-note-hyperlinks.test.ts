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
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Editable link destinations and labels recorded from LibreOffice WASM 2.7.2.
const references = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-note-hyperlinks/reference.json", import.meta.url), "utf8")) as Record<string, string[][]>;
for (const [name, expected] of Object.entries(references)) for (const route of (name.endsWith("collision") ? ["async", "file", "command"] : ["async"]) as ("async" | "file" | "command")[])
it(`preserves note-local hyperlinks: ${name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-note-hyperlinks/${name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
  const parts = readZipArchiveEntries(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  const nodes = ["content.xml", "styles.xml"].flatMap(part => [...elements(parseXml(decode(parts.get(part)), {retainContent: true}))]);
  assert.deepEqual(nodes.filter(node => node.localName === "a").map(link => [text(link), attr(link, "href")]), expected);
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

for (const mode of ["success", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds note hyperlink ODT I/O and cleans up on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-note-hyperlinks/note-hyperlink-footnote-collision.docx", import.meta.url)));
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
    assert.equal(["content.xml", "styles.xml"].flatMap(part => [...elements(parseXml(decode(parts.get(part))))]).filter(node => node.localName === "a").length, 2);
  } else {
    await assert.rejects(operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
  if (mode === "storage" || mode === "success") assert.ok(created > 0);
  assert.equal(closed, created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

for (const kind of ["footnote", "endnote"]) it(`preserves ${kind} multi-run link styles, adjacent boundaries and a streamed UTF-8 target`, async () => {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-note-hyperlinks/note-hyperlink-${kind}-collision.docx`, import.meta.url))));
  const uri = "https://example.test/" + "é".repeat(17000) + "?a=1&b=2";
  parts.set(`word/_rels/${kind}s.xml.rels`, encode(decode(parts.get(`word/_rels/${kind}s.xml.rels`)).replace(`https://example.test/${kind}`, uri.replaceAll("&", "&amp;"))));
  const originalNotes = decode(parts.get(`word/${kind}s.xml`));
  const remainingNotes = originalNotes.slice(originalNotes.indexOf(`<w:${kind} w:id="2">`), originalNotes.lastIndexOf(`</w:${kind}s>`));
  parts.set(`word/${kind}s.xml`, encode(`<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:${kind} w:id="1"><w:p><w:r><w:t>Before</w:t></w:r><w:hyperlink r:id="rIdHyperlink"><w:r><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:t xml:space="preserve">Open </w:t></w:r><w:r><w:rPr><w:i/><w:u w:val="double"/></w:rPr><w:t>target</w:t></w:r></w:hyperlink><w:hyperlink r:id="rIdHyperlink"/><w:r><w:t>After</w:t></w:r></w:p></w:${kind}>${remainingNotes}</w:${kind}s>`));
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(output.get("content.xml")), {retainContent: true}))];
  const note = nodes.find(node => node.localName === "note-body")!;
  assert.equal(text(note), "BeforeOpen targetAfter");
  const links = [...elements(note)].filter(node => node.localName === "a");
  assert.deepEqual(links.map(link => text(link)), ["Open ", "target"]);
  for (const link of links) assert.equal(attr(link, "href"), uri);
  const spans = links.flatMap(link => link.children);
  assert.equal(spans.length, 2);
  const properties = spans.map(span => nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!.children[0]!);
  assert.equal(attr(properties[0]!, "font-weight"), "bold");
  assert.equal(attr(properties[0]!, "color"), "#123456");
  assert.equal(attr(properties[1]!, "font-style"), "italic");
  assert.equal(attr(properties[1]!, "text-underline-type"), "double");
});

for (const kind of ["footnote", "endnote"]) it(`rejects a missing ${kind} relationship without using the body link`, async () => {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-note-hyperlinks/note-hyperlink-${kind}-collision.docx`, import.meta.url))));
  parts.delete(`word/_rels/${kind}s.xml.rels`);
  const input = createStoredZipArchive(Object.fromEntries(parts)), saved = encode("previous");
  const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Unsupported DOCX ${kind} hyperlink: expected external relationship`));
  assert.deepEqual(files.get("/source.docx"), input);
  assert.deepEqual(files.get("/source.odt"), saved);
  assert.deepEqual([...files.keys()].sort(), ["/source.docx", "/source.odt"]);
});
