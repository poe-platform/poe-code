import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./html-docx-footnote-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function flow(node: XmlElement): string {
  if (node.localName === "footnoteReference") return "[NOTE]";
  if (node.localName === "br") return "\n";
  return node.content.map(part => part.kind === "element" ? flow(part) : part.kind === "text" ? part.text : "").join("");
}
function verify(output: Uint8Array, expected: Pick<typeof reference.cases[number], "body" | "notes">) {
  const entries = readZipArchiveEntries(output);
  const document = parseXml(decode(entries.get("word/document.xml")), {retainContent: true});
  const nodes = [...elements(document)], references = nodes.filter(node => node.localName === "footnoteReference");
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(flow).filter(Boolean), expected.body.filter(Boolean));
  assert.equal(references.length, expected.notes.length);
  assert.equal(nodes.filter(node => node.localName === "endnoteReference").length, 0);
  if (!expected.notes.length) {assert.equal(entries.has("word/footnotes.xml"), false); return;}
  const notes = [...elements(parseXml(decode(entries.get("word/footnotes.xml")), {retainContent: true}))]
    .filter(node => node.localName === "footnote" && !attr(node, "type"));
  assert.equal(new Set(references.map(node => attr(node, "id"))).size, notes.length);
  assert.deepEqual(references.map(node => {
    const note = notes.find(note => attr(note, "id") === attr(node, "id"));
    assert.ok(note, "footnote reference must resolve");
    assert.equal([...elements(note)].filter(node => node.localName === "footnoteRef").length, 1);
    return note.children.filter(node => node.localName === "p").map(flow);
  }), expected.notes);
  const relationships = parseXml(decode(entries.get("word/_rels/document.xml.rels")));
  assert.ok(relationships.children.some(node => attr(node, "Type")?.endsWith("/footnotes") && attr(node, "Target") === "footnotes.xml"));
  const types = parseXml(decode(entries.get("[Content_Types].xml")));
  assert.ok(types.children.some(node => attr(node, "PartName") === "/word/footnotes.xml" && attr(node, "ContentType")?.endsWith(".footnotes+xml")));
}

for (const sample of reference.cases) it(`imports recorded HTML ${sample.name} as DOCX`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/input.docx")!, sample);
  assert.deepEqual(input, original);
});

const pair = reference.cases.find(sample => sample.name === "footnote-pair")!;
for (const route of ["async", "file", "command"] as const) it(`imports linked HTML footnotes through ${route}`, async () => {
  const input = encode(pair.html), original = input.slice(), args = ["--headless", "--convert-to", "docx", "/input.html"];
  if (route === "async") {
    const files = new Map([["/input.html", input]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    verify(files.get("/input.docx")!, pair);
    assert.deepEqual(input, original);
    return;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0);
    verify(await readFuseFile(fs, "/input.docx"), pair);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.html"]);
  } finally {await fs.destroy();}
});

for (const failure of ["output limit", "cancel"] as const) it(`keeps HTML footnote DOCX atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel HTML footnotes"), scratch = new Set<unknown>();
  const input = encode(pair.html), previous = encode("previous DOCX");
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(["--convert-to", "docx", "/input.html"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.html"]);
  } finally {await fs.destroy();}
});

it("preserves consecutive anchors, script classes, note paragraphs and escaped text", () => {
  const source = '<div id="sdfootnote42"><p><a class="sdfootnotesym-western" name="sdfootnote42sym" href="#sdfootnote42anc">42</a>First &amp; &lt;note&gt;<br>next</p><p>Last.</p></div>' +
    '<p>Before <a class="SDFOOTNOTEANC-western" name="sdfootnote42anc" href="#sdfootnote42sym">42</a>' +
    '<a class="sdfootnoteanc" name="sdfootnote7anc" href="#sdfootnote7sym">7</a>after <a href="https://example.com">link</a>.</p>' +
    '<div id="sdfootnote7"><p><a class="sdfootnotesym" name="sdfootnote7sym" href="#sdfootnote7anc">7</a></p></div>';
  const files = new Map([["/input.html", encode(source)]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/input.docx")!, {body: ["Before [NOTE][NOTE]after link."], notes: [["First & <note>\nnext", "Last."], [""]]});
  const entries = readZipArchiveEntries(files.get("/input.docx")!);
  const relationships = parseXml(decode(entries.get("word/_rels/document.xml.rels")));
  assert.ok(relationships.children.some(node => attr(node, "Target") === "https://example.com"));
});

it("retains a footnote in a table cell without merging its adjacent runs", () => {
  const source = '<table><tr><td>Before<a class="sdfootnoteanc" name="sdfootnote1anc" href="#sdfootnote1sym">1</a>after</td></tr></table>' +
    '<div id="sdfootnote1"><p><a class="sdfootnotesym" name="sdfootnote1sym" href="#sdfootnote1anc">1</a>Note</p></div>';
  const files = new Map([["/input.html", encode(source)]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/input.docx")!, {body: ["Before[NOTE]after"], notes: [["Note"]]});
});
