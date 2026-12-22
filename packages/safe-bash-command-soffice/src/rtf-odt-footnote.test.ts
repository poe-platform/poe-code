import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-footnote.json" with {type: "json"};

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
          assert.ok(child.children[1]!.children.every(n => n.name === "text:p"), "note paragraphs must be direct children for Writer layout");
          assert.ok(![...elements(child.children[1]!)].some(n => attr(n, "text:style-name") === "Source_20_Text"), "whitespace carriers must not change note fonts");
          assert.ok(attr(child, "text:id")); ids.push(attr(child, "text:id")!);
          notes.push({paragraph: paragraphs.length, offset: value.length, kind: attr(child, "text:note-class"),
            citation: text(child.children[0]!), body: [...elements(child.children[1]!)].filter(n => n.name === "text:p").map(text)});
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
  return {paragraphs, notes};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

for (const sample of recorded.records) it(`retains editable RTF footnotes in ODT: ${sample.id}`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!), {paragraphs: sample.paragraphs, notes: sample.notes});
  assert.deepEqual(files.get("/input.rtf"), original);
});

for (const route of ["command", "file"] as const) it(`keeps distinct RTF-to-ODT footnotes through ${route}`, async () => {
  const sample = recorded.records.find(r => r.id === "footnote-pair")!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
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

it("retains an empty footnote in an otherwise empty paragraph", async () => {
  const files = new Map([["/input.rtf", encode("{\\rtf1{\\super\\chftn{\\footnote\\chftn }}}")]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!), {paragraphs: [""],
    notes: [{paragraph: 0, offset: 0, kind: "footnote", citation: "1", body: [""]}]});
});

it("preserves note paragraphs, escaped text and chunk boundaries", async () => {
  const prefix = "x".repeat(1023), body = `${prefix}😀 & <note>  text\tend\nline`;
  const input = encode(`{\\rtf1\\ansi Before {\\super\\chftn{\\*\\footnote\\chftn ${prefix}\\u-10179?\\u-8704? & <note>  text\\tab end\\line line\\par\\par Second.\\par}}after.\\par}`);
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!), {paragraphs: ["Before after."],
    notes: [{paragraph: 0, offset: 7, kind: "footnote", citation: "1", body: [body, "", "Second."]}]});
  assert.deepEqual(files.get("/input.rtf"), input);
});

it("keeps footnote bindings when the ODT is reopened as DOCX", async () => {
  const sample = recorded.records.find(r => r.id === "footnote-pair")!, files = new Map([["/input.rtf", encode(sample.rtf)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.equal((await runSofficeCli(["--convert-to", "docx", "/input.odt"], files)).exitCode, 0);
  const parts = readZipArchiveEntries(files.get("/input.docx")!), xml = (name: string) => parseXml(decode(parts.get(name)));
  const anchors = [...elements(xml("word/document.xml"))].filter(n => n.name === "w:footnoteReference");
  assert.equal(anchors.length, 2);
  assert.equal(new Set(anchors.map(n => attr(n, "w:id"))).size, 2);
  const notes = xml("word/footnotes.xml").children;
  assert.deepEqual(anchors.map(anchor => {
    const note = notes.find(n => attr(n, "w:id") === attr(anchor, "w:id"))!;
    assert.ok(note);
    return note.children.filter(n => n.name === "w:p").map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join(""));
  }), sample.notes.map(n => n.body));
});

it("keeps synchronous ODT rejection atomic for RTF footnotes", () => {
  const input = encode(recorded.records[0]!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(files.get("/input.odt"), saved);
});

for (const mode of ["input limit", "output limit", "cancel", "output open"] as const)
it(`preserves RTF source, previous ODT and cleanup on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const input = encode(recorded.records[0]!.rtf), saved = encode("previous ODT");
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
