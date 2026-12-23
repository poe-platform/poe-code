import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-rtf-bookmarks/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-bookmarks/${name}`, import.meta.url)));
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function inspect(xml: string) {
  const paragraphs: {text: string; marks: {kind: string; name: string; offset: number}[]}[] = [];
  const names = new Map<string, string>();
  const walk = (node: XmlElement, parent?: XmlElement) => {
    assert.ok(!["fldSimple", "fldChar", "instrText"].includes(node.localName), "no invented fields");
    if (node.localName === "p") paragraphs.push({text: "", marks: []});
    const paragraph = paragraphs.at(-1);
    if (node.localName === "t") paragraph!.text += node.text;
    if (node.localName === "bookmarkStart" || node.localName === "bookmarkEnd") {
      assert.equal(parent?.localName, "p", "bookmark endpoints are paragraph children");
      const id = attr(node, "id")!;
      if (node.localName === "bookmarkStart") names.set(id, attr(node, "name")!);
      assert.ok(names.has(id), "each end matches a start");
      paragraph!.marks.push({kind: node.localName, name: names.get(id)!, offset: paragraph!.text.length});
    }
    for (const child of node.children) walk(child, node);
  };
  walk(parseXml(xml));
  return paragraphs;
}
async function reread(rtf: Uint8Array) {
  const files = new Map([["/output.rtf", rtf]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/output.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return inspect(decode(readZipArchiveEntries(files.get("/output.docx")!).get("word/document.xml")!));
}
for (const sample of reference.cases) it(`preserves the recorded ${sample.name} body bookmark through the command`, async t => {
  const input = fixture(`${sample.name}.docx`), original = input.slice(), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.docx", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0);
  const output = await readFuseFile(fs, "/output/input.rtf"), rtf = decode(output);
  assert.equal(rtf.split("{\\*\\bkmkstart Topic}").length - 1, 1);
  assert.equal(rtf.split("{\\*\\bkmkend Topic}").length - 1, 1);
  assert.ok(rtf.includes("\\pgnrestart\\pgnstarts7"), "retain the authored section restart");
  assert.ok(!rtf.includes("\\field"), "field-free controls stay field-free");
  const expected = inspect(decode(fixture(`${sample.name}-reread.xml`)));
  assert.deepEqual(expected, [
    {text: "Reference: control End.", marks: []},
    {text: "Before target Target phrase after target.", marks: [
      {kind: "bookmarkStart", name: "Topic", offset: sample.start},
      {kind: "bookmarkEnd", name: "Topic", offset: sample.end}
    ]}
  ]);
  assert.deepEqual(await reread(output), expected, "match XML boundaries from the recorded WASM reread");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.rtf"]);
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const start = (id: number, name: string) => `<w:bookmarkStart w:id="${id}" w:name="${name}"/>`;
const end = (id: number) => `<w:bookmarkEnd w:id="${id}"/>`;
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}
it("keeps Unicode boundaries, crossing ranges, end points and empty paragraphs", async () => {
  const input = document(`<w:p>${run("é😀 ")}${start(1, "A&amp;é")}${start(2, "B")}${run("TARGET")}${end(1)}${run(" tail")}</w:p>` +
    `<w:p>${run("next")}${end(2)}${start(3, "AtEnd")}${end(3)}</w:p><w:p>${start(4, "Empty")}${end(4)}</w:p>`);
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await reread(files.get("/input.rtf")!), inspect(decode(readZipArchiveEntries(input).get("word/document.xml")!)));
});

it("streams escaped bookmark names and text across storage chunks", async () => {
  const name = "目é".repeat(4000) + "{\\}", label = "é😀 ".repeat(2400);
  const input = document(`<w:p>${run(label)}${start(1, name)}${run("TARGET")}${end(1)}</w:p>`);
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await reread(files.get("/input.rtf")!), inspect(decode(readZipArchiveEntries(input).get("word/document.xml")!)));
});

for (const mode of ["output limit", "cancel", "publish"] as const) it(`keeps source, prior output and storage clean on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const input = mode === "output limit" ? document(`<w:p>${start(1, "目".repeat(1000))}${end(1)}</w:p>`) : fixture("range.docx"), previous = encode("previous output");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.rtf", previous);
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publish") throw new Error(mode);
      if (mode === "cancel") controller.abort();
      return fs.publish!(...args);
    }
  };
  let diagnostic = "";
  const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem, signal: controller.signal,
    limits: mode === "output limit" ? {maxOutputBytes: 1024} : {}, stdout: sinks.stdout,
    stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
  if (mode === "output limit") {
    assert.equal((await operation).exitCode, 1);
    assert.ok(diagnostic.includes("outputBytes limit exceeded"), diagnostic);
  } else await assert.rejects(operation);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  assert.equal(scratch.size, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
