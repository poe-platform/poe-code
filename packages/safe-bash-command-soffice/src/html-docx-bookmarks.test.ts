import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parse, serialize, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-html-bookmark-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned fonts.
// Archive SHA-256: 9c0df8824bbd66966b6b7915e8038d4b2131269412bbc528533173b706899aa3.
// All eight recorded destinations are paired point bookmarks at paragraph starts.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const textOf = (node: XmlElement) => [...elements(node)].filter(child => child.name === "w:t").map(child => child.text).join("");
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), document = parseXml(decode(parts.get("word/document.xml")));
  const paragraphs = [...elements(document)].filter(node => node.name === "w:p");
  const targets: {name: string; paragraph: number; text: string}[] = [], ids = new Set<string>();
  let ends = 0;
  for (const [paragraph, node] of paragraphs.entries()) {
    const children = [...elements(node)].filter(child => child.name === "w:bookmarkStart" || child.name === "w:bookmarkEnd" || child.name === "w:t" && child.text);
    for (const [index, child] of children.entries()) {
      if (child.name === "w:bookmarkEnd") ends++;
      if (child.name !== "w:bookmarkStart") continue;
      const id = attr(child, "w:id")!, name = attr(child, "w:name")!;
      assert.ok(id && Number.isInteger(Number(id)) && Number(id) >= 0);
      assert.ok(!ids.has(id)); ids.add(id);
      assert.equal(children[index + 1]!.name, "w:bookmarkEnd");
      assert.equal(attr(children[index + 1]!, "w:id"), id);
      assert.equal(children.slice(0, index).filter(child => child.name === "w:t").map(child => child.text).join(""), "");
      targets.push({name, paragraph, text: textOf(node)});
    }
  }
  assert.equal(ends, ids.size);
  return {parts, document, targets, text: paragraphs.map(textOf)};
}
function unmarkHtml(node: DefaultTreeAdapterMap["node"]): void {
  if ("attrs" in node) node.attrs = node.attrs.filter(attr => attr.name !== "id" && attr.name !== "name");
  if ("childNodes" in node) node.childNodes.forEach(unmarkHtml);
}
function unmarkDocx(node: XmlElement): unknown {
  const {content: ignoredContent, ...element} = node;
  return {...element, children: node.children.filter(child => child.name !== "w:bookmarkStart" && child.name !== "w:bookmarkEnd" && !(child.name === "w:r" && textOf(child) === "")).map(unmarkDocx)};
}

for (const sample of cases) it(`preserves recorded HTML DOCX point destinations: ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {parts, document, targets, text} = inspect(files.get("/input.docx")!);
  // The page-break case currently emits an extra empty paragraph. Bookmark
  // ownership follows the actual destination; pagination is independently owned.
  assert.deepEqual(targets.map(target => ({...target, paragraph: text.slice(0, target.paragraph).filter(Boolean).length})), sample.targets);
  assert.deepEqual(text.filter(Boolean), sample.text);
  const plain = parse(sample.html); unmarkHtml(plain);
  const control = new Map([["/input.html", encode(serialize(plain))]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], control).exitCode, 0);
  const unmarked = inspect(control.get("/input.docx")!);
  assert.deepEqual(unmarkDocx(document), unmarkDocx(unmarked.document));
  parts.delete("word/document.xml"); unmarked.parts.delete("word/document.xml");
  assert.deepEqual(parts, unmarked.parts);
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.html"]);
});

it("retains escaped and adjacent point destinations with styled text and external relationships", () => {
  const files = new Map([["/input.htm", encode('<p id="First"><a name="&lt;&amp;&quot;Ω&gt;"></a><a id="Second"><b>Same</b></a></p><p>Same</p><p id="Empty"></p><h2 id="Heading"><a href="https://example.org"><i>Same</i></a></h2>')]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.htm"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {targets, text, document, parts} = inspect(files.get("/input.docx")!);
  assert.deepEqual(text, ["Same", "Same", "", "Same"]);
  assert.deepEqual(targets, [
    ...["First", '<&"Ω>', "Second"].map(name => ({name, paragraph: 0, text: "Same"})),
    {name: "Empty", paragraph: 2, text: ""}, {name: "Heading", paragraph: 3, text: "Same"}
  ]);
  const runs = [...elements(document)].filter(node => node.name === "w:r" && textOf(node));
  assert.ok([...elements(runs[0]!)].some(node => node.name === "w:b"));
  assert.ok([...elements(runs[2]!)].some(node => node.name === "w:i"));
  const relationship = parseXml(decode(parts.get("word/_rels/document.xml.rels"))).children.find(node => attr(node, "Target") === "https://example.org")!;
  const link = [...elements(document)].find(node => node.name === "w:hyperlink")!;
  assert.equal(attr(link, "r:id"), attr(relationship, "Id"));
  assert.equal(textOf(link), "Same");
});

const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
for (const route of ["async", "file", "command"] as const) it(`retains HTML DOCX destinations through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === "mixed")!;
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.htm", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "docx", "/input.htm"];
  try {
    await writeFuseFile(fs, "/input.htm", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")).targets, sample.targets);
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, "/input.htm"), original);
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/input.docx", "/input.htm"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps HTML DOCX destination output atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel HTML destinations"), handles = new Set<unknown>();
  const input = encode(cases.find(sample => sample.name === "mixed")!.html), previous = encode("previous DOCX");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.htm", input); await writeFuseFile(backing, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.htm"], {
      filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: sinks.stderr, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.htm"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.htm"]);
  } finally {await backing.destroy();}
});
