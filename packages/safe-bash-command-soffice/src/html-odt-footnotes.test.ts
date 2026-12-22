import assert from "node:assert/strict";
import {it} from "node:test";
import reference from "./fixtures/html-odt-footnotes.json" with {type: "json"};
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const {cases} = reference;
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement, skipNotes = false): string {
  if (skipNotes && node.localName === "note") return "[NOTE]";
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part, skipNotes) : part.kind === "text" ? part.text : "").join("");
}
function verify(output: Uint8Array, expected: typeof cases[number]) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const nodes = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const notes = nodes.filter(node => node.localName === "note");
  assert.deepEqual(notes.map(node => attr(node, "note-class")), expected.notes.map(() => "footnote"));
  assert.equal(new Set(notes.map(node => attr(node, "id"))).size, notes.length);
  assert.deepEqual(notes.map(node => ({citation: text(node.children.find(child => child.localName === "note-citation")!),
    paragraphs: [...elements(node.children.find(child => child.localName === "note-body")!)].filter(child => child.localName === "p").map(child => text(child))})), expected.notes);
  const body = nodes.find(node => node.localName === "text")!;
  const paragraphs = [...elements(body)].filter(node => node.localName === "p" && !notes.some(note => [...elements(note)].includes(node)));
  assert.deepEqual(paragraphs.map(node => text(node, true)), expected.paragraphs);
  if (expected.name === "footnote-ordinary-links") assert.deepEqual(nodes.filter(node => node.localName === "a").map(node => attr(node, "href")), ["#sdfootnote1sym", "#sdfootnote1anc"]);
}
for (const expected of cases) it(`imports recorded HTML footnotes into editable ODT: ${expected.name}`, async () => {
  const input = encode(expected.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/input.odt")!, expected);
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()].sort(), ["/input.html", "/input.odt"]);
  if (expected.name === "footnote-pair") {
    const reread = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    const parts = readZipArchiveEntries(files.get("/input.docx")!);
    const body = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
    const notes = [...elements(parseXml(decode(parts.get("word/footnotes.xml"))))].filter(node => node.localName === "footnote" && !attr(node, "type"));
    assert.deepEqual(body.filter(node => node.localName === "footnoteReference").map(node => attr(node, "id")), notes.map(node => attr(node, "id")));
    assert.deepEqual(notes.map(node => [...elements(node)].filter(child => child.localName === "p").map(child => text(child))), expected.notes.map(note => note.paragraphs));
  }
});
for (const route of ["file", "command"] as const) it(`imports HTML footnotes through ${route}`, async () => {
  const expected = cases[1]!, input = encode(expected.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    const args = ["--headless", "--convert-to", "odt", "/input.html"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    verify(await readFuseFile(fs, "/input.odt"), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "input.odt"]);
  } finally {await fs.destroy();}
});
it("keeps ODT conversion explicitly asynchronous without changing files", () => {
  const files = new Map([["/input.html", encode(cases[0]!.html)], ["/input.odt", encode("previous")]]), original = new Map(files);
  const result = runSofficeCliSync(["--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous"));
  assert.deepEqual(files, original);
});
for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps HTML footnote ODT atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel HTML footnotes"), scratch = new Set<unknown>();
  const input = encode(cases[1]!.html), previous = encode("previous ODT");
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.odt", previous);
    await assert.rejects(() => runSofficeFileCli(["--convert-to", "odt", "/input.html"], {filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "cancel" ? reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "input.odt"]);
  } finally {await fs.destroy();}
});
it("keeps rich footnote bodies and ordinary links in reference order", async () => {
  const anchor = (id: number) => `<a class="sdfootnoteanc" name="sdfootnote${id}anc" href="#sdfootnote${id}sym"><sup>${id}</sup></a>`;
  const note = (id: number, body: string) => `<div id="sdfootnote${id}"><p><a class="sdfootnotesym" name="sdfootnote${id}sym" href="#sdfootnote${id}anc">${id}</a>${body}</p></div>`;
  const html = `<p><a href="https://example.com/body">Before</a>${anchor(42)} between ${anchor(7)} after.</p>` +
    note(7, "Second note.") + note(42, 'First <b>bold &amp; text</b>.<br>New line.</p><p>More <a href="https://example.com/note">detail</a>.');
  const expected = {name: "rich", html, notes: [{citation: "1", paragraphs: ["First bold & text.\nNew line.", "More detail."]}, {citation: "2", paragraphs: ["Second note."]}], paragraphs: ["Before[NOTE] between [NOTE] after."]};
  const files = new Map([["/input.html", encode(html)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.odt")!;
  verify(output, expected);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))];
  assert.deepEqual(nodes.filter(node => node.localName === "a" && text(node)).map(node => attr(node, "href")), ["https://example.com/body", "https://example.com/note"]);
  const bold = nodes.find(node => node.localName === "span" && text(node) === "bold & text")!;
  assert.ok(bold, "note bold span");
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(bold, "style-name"));
  assert.ok(style && [...elements(style)].some(node => attr(node, "font-weight") === "bold"), "bold note style");
});
