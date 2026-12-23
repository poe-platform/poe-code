import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-odt-comments/expected.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-comments/${name}.rtf`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  if (node.name === "text:tab") return "\t";
  if (node.name === "text:line-break") return "\n";
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
function inspect(bytes: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get("content.xml")), {retainContent: true});
  const body = [...elements(root)].find(node => node.name === "office:text")!;
  const comments: {author: string; date: string; paragraphs: string[]}[] = [], paragraphs: string[] = [];
  const anchors: {kind: string; id: number; paragraph: number; offset: number}[] = [], names = new Map<string, number>();
  const inline = (node: XmlElement, paragraph: number): void => {
    if (node.name === "office:annotation" || node.name === "office:annotation-end") {
      const name = attr(node, "office:name");
      if (node.name === "office:annotation") {
        assert.ok(!name || !names.has(name), "annotation names must be unique");
        if (name) names.set(name, comments.length);
        comments.push({author: node.children.filter(child => child.name === "dc:creator").map(text).join(""),
          date: node.children.filter(child => child.name === "dc:date").map(text).join(""),
          paragraphs: node.children.filter(child => child.name === "text:p").map(text)});
      } else assert.ok(name && names.has(name), "range end must bind an annotation");
      anchors.push({kind: node.localName, id: name ? names.get(name)! : comments.length - 1, paragraph, offset: paragraphs[paragraph]!.length});
      return;
    }
    if (["text:s", "text:tab", "text:line-break"].includes(node.name)) {paragraphs[paragraph] += text(node); return;}
    for (const part of node.content) {
      if (part.kind === "text") paragraphs[paragraph] += part.text;
      else if (part.kind === "element") inline(part, paragraph);
    }
  };
  const visit = (node: XmlElement) => {
    if (node.name === "text:p" || node.name === "text:h") {paragraphs.push(""); inline(node, paragraphs.length - 1);}
    else for (const child of node.children) visit(child);
  };
  visit(body);
  return {comments, anchors, paragraphs};
}
async function convert(input: Uint8Array, route: "async" | "file" | "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", "odt", "/input.rtf"], sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt");
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Author replacements already present in the RTF are intentional. Section-related
// empty paragraphs on Writer reread are independent of these typed annotations.
for (const reference of references) it(`retains recorded RTF comments in ODT: ${reference.name}`, async () => {
  const input = fixture(reference.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  assert.deepEqual(inspect(await convert(input, "async")), {comments: reference.comments, anchors: reference.anchors, paragraphs: reference.paragraphs});
});
for (const route of ["file", "command"] as const) it(`retains ODT comment bindings through ${route}`, async () => {
  const reference = references.find(value => value.name === "docx-pair")!;
  assert.deepEqual(inspect(await convert(fixture(reference.name), route)), {comments: reference.comments, anchors: reference.anchors, paragraphs: reference.paragraphs});
});
it("keeps synchronous ODT conversion explicit and leaves existing files intact", () => {
  const input = fixture("docx-pair"), saved = Uint8Array.of(1, 2), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("requires the asynchronous"));
  assert.deepEqual(files.get("/input.odt"), saved); assert.deepEqual(files.get("/input.rtf"), input);
});
for (const mode of ["input limit", "output limit", "cancel", "output open"] as const) it(`keeps comment conversion atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const input = fixture("docx-pair"), saved = Uint8Array.of(1, 2, 3);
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
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 8} : mode === "output limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}}), error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input); assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("keeps crossing ranges and point anchors across paragraphs and Unicode text", async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\uc1 {\*\atrfstart 7}A\par {\*\atrfstart 3}caf\u233?\u-10179?\u-8704?{\*\atrfend 7}{\*\atnauthor First}\chatn{\*\annotation{\*\atnref 7}one\line line\par \par three} last{\*\atrfend 3}{\*\atnauthor Second}\chatn{\*\annotation{\*\atnref 3}two}{\*\atnauthor Point}\chatn{\*\annotation point}}`);
  assert.deepEqual(inspect(await convert(input, "async")), {
    paragraphs: ["A", "café😀 last"],
    comments: [{author: "First", date: "", paragraphs: ["one\nline", "", "three"]}, {author: "Second", date: "", paragraphs: ["two"]}, {author: "Point", date: "", paragraphs: ["point"]}],
    anchors: [{kind: "annotation", id: 0, paragraph: 0, offset: 0}, {kind: "annotation", id: 1, paragraph: 1, offset: 0},
      {kind: "annotation-end", id: 0, paragraph: 1, offset: 6}, {kind: "annotation-end", id: 1, paragraph: 1, offset: 11},
      {kind: "annotation", id: 2, paragraph: 1, offset: 11}]
  });
});
it("streams comment text and metadata across retained pages", async () => {
  const prefix = "x".repeat(16383), value = prefix + "😀&<>";
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\uc1 Before{\*\atnauthor ${prefix}\u-10179?\u-8704?&<>}\chatn{\*\annotation ${prefix}\u-10179?\u-8704?&<>\par }After}`);
  assert.deepEqual(inspect(await convert(input, "async")), {paragraphs: ["BeforeAfter"],
    comments: [{author: value, date: "", paragraphs: [value, ""]}], anchors: [{kind: "annotation", id: 0, paragraph: 0, offset: 6}]});
});
it("retains a point comment in an otherwise empty paragraph", async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1 Before\par {\*\atnauthor A}\chatn{\*\annotation Only}\par After}`);
  assert.deepEqual(inspect(await convert(input, "async")), {paragraphs: ["Before", "", "After"],
    comments: [{author: "A", date: "", paragraphs: ["Only"]}], anchors: [{kind: "annotation", id: 0, paragraph: 1, offset: 0}]});
});
