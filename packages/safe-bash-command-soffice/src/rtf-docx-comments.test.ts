import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-docx-comments/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0.
// Inputs are exact WASM RTF exports. Expected comments and anchors come from
// their WASM DOCX rereads; legacy author replacements already exist in RTF.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/rtf-docx-comments/${name}.rtf`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), xml = (name: string) => parseXml(new TextDecoder().decode(parts.get(name)), {retainContent: true});
  const body = [...elements(xml("word/document.xml"))];
  const bodyParagraphs = body.filter(n => n.name === "w:p").map(text);
  let offset = 0, content = "";
  const anchors: {kind: string; id: string; offset: number; rangeText?: string}[] = [], starts = new Map<string, number>();
  for (const n of body) {
    if (n.name === "w:t") {offset += text(n).length; content += text(n);}
    if (["w:commentRangeStart", "w:commentRangeEnd", "w:commentReference"].includes(n.name)) {
      const id = attr(n, "w:id")!, kind = n.localName;
      if (kind === "commentRangeStart") starts.set(id, offset);
      anchors.push({kind, id, offset, ...(kind === "commentRangeEnd" ? {rangeText: content.slice(starts.get(id), offset)} : {})});
    }
  }
  const comments = parts.has("word/comments.xml") ? [...elements(xml("word/comments.xml"))].filter(n => n.name === "w:comment").map(n => ({
    id: attr(n, "w:id"), author: attr(n, "w:author") ?? "", date: attr(n, "w:date") ?? "", initials: attr(n, "w:initials") ?? "", paragraphs: n.children.filter(p => p.name === "w:p").map(text)
  })) : [];
  if (comments.length) {
    assert.ok([...elements(xml("word/_rels/document.xml.rels"))].some(n => attr(n, "Type")?.endsWith("/comments") && attr(n, "Target") === "comments.xml"));
    assert.ok([...elements(xml("[Content_Types].xml"))].some(n => attr(n, "PartName") === "/word/comments.xml"));
  }
  return {bodyParagraphs, anchors, comments};
}
for (const route of ["async", "sync"]) for (const {name, ...expected} of cases) it(`imports recorded ${name} RTF comments into editable DOCX (${route})`, async () => {
  const source = await fixture(name), original = source.slice(), files = new Map([["/input.rtf", source]]);
  const result = route === "sync" ? runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files) : await runSofficeCli(["--convert-to", "docx", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/input.docx")!), expected);
  assert.deepEqual(source, original);
});
for (const api of ["file", "command"]) for (const mode of ["success", "limit", "cancel"]) it(`${api} comment DOCX ${mode} preserves source and atomic output`, async () => {
  const source = await fixture("docx-pair"), original = source.slice(), prior = new TextEncoder().encode("prior output"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.rtf", source); await writeFuseFile(fs, "/input.docx", prior);
    let stderr = "";
    const options = mode === "limit" ? {limits: {maxOutputBytes: 700}} : {};
    const args = ["--convert-to", "docx", "/input.rtf"], stdout = {async write() {}}, errors = {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}};
    const command = createSofficeCommand(options);
    const execution = api === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, stdout, stderr: errors, ...options})
      : command.execute({command: command.name, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr: errors});
    if (mode !== "success") await assert.rejects(async () => execution);
    else assert.equal((await execution).exitCode, mode === "success" ? 0 : 1, stderr);
    if (mode === "success") {const {name: ignoredName, ...expected} = cases[2]!; assert.deepEqual(inspect(await readFuseFile(fs, "/input.docx")), expected);}
    else assert.deepEqual(await readFuseFile(fs, "/input.docx"), prior);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});

for (const route of ["sync", "file"]) it(`preserves crossing ranges, empty paragraphs, escapes, and point metadata (${route})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1{\*\atrfstart first}A\par {\*\atrfstart second}\b caf\u233? \u-10179?{\u-8704?}{\*\atrfend first}{\*\atnid X}{\*\atnauthor A\{B\} "&"}{\*\annotation{\*\atnref first}one\line two\par\par three} Z{\*\atrfend second}{\*\annotation{\*\atnref second}second}{\*\annotation point}}`);
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files)
      : await runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const output = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    const actual = inspect(output);
    assert.deepEqual(actual.bodyParagraphs, ["A", "café 😀 Z"]);
    assert.deepEqual(actual.comments.map(c => [c.author, c.initials, c.paragraphs]), [['A{B} "&"', "X", ["onetwo", "", "three"]], ["", "", ["second"]], ["", "", ["point"]]]);
    assert.deepEqual(actual.anchors.map(a => [a.kind, a.id, a.offset]), [
      ["commentRangeStart", "0", 0], ["commentRangeStart", "1", 1], ["commentRangeEnd", "0", 8], ["commentReference", "0", 8],
      ["commentRangeEnd", "1", 10], ["commentReference", "1", 10], ["commentReference", "2", 10]
    ]);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true});
    const runs = [...elements(document)].filter(n => n.name === "w:r" && text(n));
    assert.ok(runs.filter(n => text(n) !== "A").every(n => [...elements(n)].some(child => child.name === "w:b")), "anchors preserve formatting on both sides");
    const comments = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/comments.xml")));
    assert.equal([...elements(comments)].filter(n => n.name === "w:br").length, 1);
  } finally {await fs.destroy();}
});

it("keeps comment definitions isolated across retained inputs and spills long Unicode bodies", async () => {
  const fs = createMemoryFuseFileSystem(), source = new TextEncoder().encode(String.raw`{\rtf1{\*\annotation ` + "x".repeat(1023) + String.raw`\u-10179?{\u-8704?} & <end>}Body}`);
  try {
    await writeFuseFile(fs, "/long.rtf", source); await writeFuseFile(fs, "/plain.rtf", new TextEncoder().encode(String.raw`{\rtf1{\*\unknown{\*\annotation hidden}}Body}`));
    const result = await runSofficeFileCli(["--convert-to", "docx", "/long.rtf", "/plain.rtf"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/long.docx")).comments[0]!.paragraphs, ["x".repeat(1023) + "😀 & <end>"]);
    assert.deepEqual(inspect(await readFuseFile(fs, "/plain.docx")).comments, []);
  } finally {await fs.destroy();}
});

for (const input of [String.raw`{\rtf1 A{\*\annotation unfinished`, String.raw`{\rtf1 A{\*\annotation outer{\*\annotation nested}}}`])
it("rejects malformed comments without replacing existing output", async () => {
  const fs = createMemoryFuseFileSystem(), source = new TextEncoder().encode(input), prior = new TextEncoder().encode("prior");
  try {
    await writeFuseFile(fs, "/input.rtf", source); await writeFuseFile(fs, "/input.docx", prior);
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 1); assert.deepEqual(await readFuseFile(fs, "/input.docx"), prior);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
