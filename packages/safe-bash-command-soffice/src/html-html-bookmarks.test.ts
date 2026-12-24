import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parse, serialize, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-html-bookmark-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM imports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned fonts.
// Archive SHA-256: 9c0df8824bbd66966b6b7915e8038d4b2131269412bbc528533173b706899aa3.
// Reference DOCX imports place point bookmarks at paragraph starts. Restoring
// empty named anchors in the diagnostic HTML retained these destinations and
// fragment links on WASM reread with identical pixels at 72/144 DPI.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
type Node = DefaultTreeAdapterMap["node"];
function* elements(node: Node): Generator<DefaultTreeAdapterMap["element"]> {
  if ("tagName" in node) yield node;
  if ("childNodes" in node) for (const child of node.childNodes) yield* elements(child);
}
function textOf(node: Node): string {
  return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(textOf).join("") : "";
}
function inspect(html: string) {
  const paragraphs = [...elements(parse(html))].filter(node => ["p", "h1", "h2", "h3", "h4", "h5", "h6", "pre"].includes(node.tagName));
  const targets: {name: string; paragraph: number; text: string}[] = [], links: {paragraph: number; uri: string; text: string}[] = [];
  for (const [paragraph, node] of paragraphs.entries()) for (const child of elements(node)) {
    const name = child.attrs.find(attr => attr.name === "name")?.value;
    const uri = child.attrs.find(attr => attr.name === "href")?.value;
    if (name) {
      assert.equal(child.tagName, "a"); assert.equal(textOf(child), "");
      targets.push({name, paragraph, text: textOf(node)});
    }
    if (uri !== undefined) links.push({paragraph, uri, text: textOf(child)});
  }
  return {text: paragraphs.map(textOf), targets, links};
}

for (const sample of cases) it(`retains recorded HTML destinations and link ownership: ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--convert-to", "html", "--outdir", "/output", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = decode(files.get("/output/input.html"));
  assert.deepEqual(inspect(html), {text: sample.text, targets: sample.targets, links: sample.links});
  const blocks = parseHtmlBlocks(html);
  assert.deepEqual(blocks.filter(block => block.kind !== "pageBreakBefore").flatMap((block, paragraph) => (block.bookmarks ?? []).filter(mark => mark.start).map(mark => ({name: mark.name, paragraph, text: block.text}))), sample.targets);
  for (const block of blocks) for (const mark of block.bookmarks ?? []) assert.equal(mark.offset, 0);

  // Destinations must be the only difference from converting the unmarked input.
  const plain = parse(sample.html);
  for (const node of elements(plain)) node.attrs = node.attrs.filter(attr => attr.name !== "id" && attr.name !== "name");
  const control = new Map([["/input.html", encode(serialize(plain))]]);
  assert.equal(runSofficeCliSync(["--convert-to", "html", "--outdir", "/output", "/input.html"], control).exitCode, 0);
  const unmarked = parse(html);
  for (const node of [...elements(unmarked)]) if (node.tagName === "a" && node.attrs.some(attr => attr.name === "name")) {
    const parent = node.parentNode!; parent.childNodes.splice(parent.childNodes.indexOf(node), 1);
  }
  assert.equal(serialize(unmarked), serialize(parse(decode(control.get("/output/input.html")))));
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()].sort(), ["/input.html", "/output/input.html"]);
});

it("keeps escaped, unlinked and adjacent destinations outside styled hyperlink labels", () => {
  const input = '<p><a href="#First">Same</a> / <a href="#Second"><b>Same</b></a></p>' +
    '<p id="First"><a name="&lt;&amp;&quot;Ω&gt;"></a><a id="Second"><i>Same</i></a></p>' +
    '<p>Same</p><p id="Empty"></p><p><a id="" name=""></a>Same</p>';
  const files = new Map([["/input.htm", encode(input)]]);
  assert.equal(runSofficeCliSync(["--convert-to", "html", "/input.htm"], files).exitCode, 0);
  const html = decode(files.get("/input.html"));
  assert.deepEqual(inspect(html), {
    text: ["Same / Same", "Same", "Same", "", "Same"],
    targets: [
      ...["First", '<&"Ω>', "Second"].map(name => ({name, paragraph: 1, text: "Same"})),
      {name: "Empty", paragraph: 3, text: ""}
    ],
    links: [{paragraph: 0, uri: "#First", text: "Same"}, {paragraph: 0, uri: "#Second", text: "Same"}]
  });
  assert.ok(html.includes('<a name="&lt;&amp;&quot;Ω&gt;"></a>'));
  assert.ok(html.includes("<i>Same</i>")); assert.ok(html.includes("<b><u>Same</u></b>"));
  const reread = parseHtmlBlocks(html);
  for (const block of reread) assert.deepEqual(block.bookmarks ?? [], (block.bookmarks ?? []).filter(mark => mark.start).flatMap(mark => [mark, {...mark, start: false}]));
});

it("normalizes point offsets without leaking destinations across paragraphs or table cells", () => {
  const blocks = parseHtmlBlocks('<p>  Before   <a id="middle">after</a>  <a name="end"></a> </p><table><tr><td><a name="cell"></a>Cell</td></tr></table><p>Next</p>');
  assert.deepEqual(blocks[0]!.bookmarks, [
    {name: "middle", offset: 7, start: true}, {name: "middle", offset: 7, start: false},
    {name: "end", offset: 12, start: true}, {name: "end", offset: 12, start: false}
  ]);
  assert.equal(blocks[0]!.text, "Before after");
  assert.equal(blocks[2]!.text, "Next"); assert.equal(blocks[2]!.bookmarks, undefined);
});

const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
for (const route of ["async", "file", "command"] as const) it(`retains named HTML destinations through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === "mixed")!;
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.htm", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "html", "/input.htm"];
  try {
    await writeFuseFile(fs, "/input.htm", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const html = decode(route === "async" ? files.get("/input.html") : await readFuseFile(fs, "/input.html"));
    assert.deepEqual(inspect(html), {text: sample.text, targets: sample.targets, links: sample.links});
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, "/input.htm"), original);
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/input.htm", "/input.html"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps HTML destination output atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel HTML destinations"), handles = new Set<unknown>();
  const input = encode(cases.find(sample => sample.name === "mixed")!.html), previous = encode("previous HTML");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.htm", input); await writeFuseFile(backing, "/input.html", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.htm"], {
      filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: sinks.stderr, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.htm"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.html"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.htm", "input.html"]);
  } finally {await backing.destroy();}
});
