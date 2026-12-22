import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {readFileSync} from "node:fs";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-endnote.json" with {type: "json"};

const samples = recorded.records.map(sample => ({...sample, input: new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-endnotes/${sample.id}.rtf`, import.meta.url)))}));
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const notes: {paragraph: number; offset: number; kind: string | undefined; citation: string; body: string[]}[] = [], ids: string[] = [];
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1))
    : node.name === "text:tab" ? "\t" : node.name === "text:line-break" ? "\n"
    : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  const paragraphs: string[] = [];
  const walk = (node: XmlElement, value: string): string => {
    for (const part of node.content) {
      if (part.kind === "text") value += part.text;
      else if (part.kind === "element") {
        const child = part;
        if (child.name === "text:note") {
          assert.deepEqual(child.children.map(c => c.name), ["text:note-citation", "text:note-body"]);
          assert.ok(attr(child, "text:id")); ids.push(attr(child, "text:id")!);
          notes.push({paragraph: paragraphs.length, offset: value.length, kind: attr(child, "text:note-class"),
            citation: text(child.children[0]!), body: child.children[1]!.children.map(text)});
        } else if (["text:s", "text:tab", "text:line-break"].includes(child.name)) value += text(child);
        else value = walk(child, value);
      }
    }
    return value;
  };
  const body = [...elements(root)].find(n => n.name === "office:text")!;
  const collect = (node: XmlElement) => {
    if (node.name === "text:p") paragraphs.push(walk(node, ""));
    else for (const child of node.children) collect(child);
  };
  collect(body);
  assert.equal(new Set(ids).size, ids.length, "each note has its own identity");
  assert.equal([...elements(root)].filter(n => n.name === "text:note").length, notes.length);
  if (notes.some(note => note.kind === "endnote")) {
    const configuration = [...elements(parseXml(decode(parts.get("styles.xml"))))].filter(n => n.name === "text:notes-configuration" && attr(n, "text:note-class") === "endnote");
    assert.equal(configuration.length, 1);
    assert.equal(attr(configuration[0]!, "style:num-format"), "i");
  }
  return {paragraphs, notes};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

for (const sample of samples) it(`retains editable RTF endnotes in ODT: ${sample.id}`, async () => {
  const input = sample.input.slice(), original = input.slice(), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!), {paragraphs: sample.paragraphs, notes: sample.notes});
  assert.deepEqual(files.get("/input.rtf"), original);
});

for (const route of ["command", "file"] as const) it(`keeps distinct RTF-to-ODT endnotes through ${route}`, async () => {
  const sample = samples.find(r => r.id === "endnote-pair")!, input = sample.input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/input.odt")), {paragraphs: sample.paragraphs, notes: sample.notes});
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});

it("keeps footnote and endnote numbering separate and retains multi-paragraph Unicode bodies", async () => {
  const long = "a".repeat(17000), input = encode(String.raw`{\rtf1 A\chftn{\*\footnote\ftnalt \chftn ${long}\u-10179?\u-8704?<&\par Second.}B\chftn{\*\footnote \chftn Foot.}C\chftn{\*\footnote\ftnalt \chftn Last.}D\par}`);
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!), {paragraphs: ["ABCD"], notes: [
    {paragraph: 0, offset: 1, kind: "endnote", citation: "i", body: [long + "😀<&", "Second."]},
    {paragraph: 0, offset: 2, kind: "footnote", citation: "1", body: ["Foot."]},
    {paragraph: 0, offset: 3, kind: "endnote", citation: "ii", body: ["Last."]}
  ]});
  assert.deepEqual(files.get("/input.rtf"), input);
});

it("retains the exported endnote bindings when ODT is reopened as DOCX", async () => {
  const sample = samples.find(r => r.id === "endnote-pair")!, files = new Map([["/input.rtf", sample.input.slice()]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const reopened = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(reopened.exitCode, 0, reopened.stderr);
  const parts = readZipArchiveEntries(files.get("/input.docx")!);
  const document = parseXml(decode(parts.get("word/document.xml")));
  const anchors = [...elements(document)].filter(n => n.name === "w:endnoteReference");
  assert.equal(anchors.length, sample.notes.length);
  const notes = parseXml(decode(parts.get("word/endnotes.xml"))).children;
  for (const [index, anchor] of anchors.entries()) {
    const matches = notes.filter(n => attr(n, "w:id") === attr(anchor, "w:id"));
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0]!.children.filter(n => n.name === "w:p").map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("")), sample.notes[index]!.body);
  }
  assert.equal([...elements(document)].filter(n => n.name === "w:footnoteReference").length, 0);
});

it("keeps an endnote anchored inside its table cell", async () => {
  const input = encode(String.raw`{\rtf1\trowd\cellx3000 A\chftn{\*\footnote\ftnalt\chftn Note.}B\cell\row}`);
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!), {paragraphs: ["AB"], notes: [
    {paragraph: 0, offset: 1, kind: "endnote", citation: "i", body: ["Note."]}
  ]});
});

it("keeps synchronous ODT rejection atomic for RTF endnotes", () => {
  const input = samples[0]!.input.slice(), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(files.get("/input.odt"), saved);
});

for (const mode of ["input limit", "output limit", "cancel", "output open"] as const)
it(`preserves RTF source, previous ODT and cleanup on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const input = samples[0]!.input.slice(), saved = encode("previous ODT");
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {if (mode === "output open") throw failure; if (mode === "cancel") controller.abort(failure);}
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
