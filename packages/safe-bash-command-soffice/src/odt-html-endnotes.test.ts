import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parse, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-html-endnotes/reference.json" with {type: "json"};

type Node = DefaultTreeAdapterMap["node"];
function* elements(node: Node): Generator<DefaultTreeAdapterMap["element"]> {
  if ("tagName" in node) yield node;
  if ("childNodes" in node) for (const child of node.childNodes) yield* elements(child);
}
const attr = (node: DefaultTreeAdapterMap["element"], name: string) => node.attrs.find(attribute => attribute.name === name)?.value;
const text = (node: Node): string => node.nodeName === "#text" ? (node as DefaultTreeAdapterMap["textNode"]).value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-html-endnotes/${name}.odt`, import.meta.url)));

function verify(bytes: Uint8Array, expected: {paragraphs: string[]; anchors: {paragraph: number; offset: number}[]; notes: string[]}) {
  const nodes = [...elements(parse(decode(bytes)))];
  const anchors = nodes.filter(node => attr(node, "class") === "sdendnoteanc");
  const symbols = nodes.filter(node => attr(node, "class") === "sdendnotesym");
  assert.equal(anchors.length, expected.notes.length, decode(bytes));
  assert.equal(symbols.length, expected.notes.length);
  const names = nodes.flatMap(node => [attr(node, "id"), attr(node, "name")].filter(value => value !== undefined));
  assert.equal(new Set(names).size, names.length);
  const paragraphs = nodes.filter(node => node.tagName === "p" && node.parentNode?.nodeName === "body");
  for (const [index, anchor] of anchors.entries()) {
    const symbol = symbols.find(node => attr(node, "name") === attr(anchor, "href")?.slice(1));
    assert.ok(symbol, "endnote target must resolve");
    assert.equal(attr(symbol, "href"), `#${attr(anchor, "name")}`);
    assert.equal(text(anchor), text(symbol));
    assert.equal(text(symbol.parentNode!).slice(text(symbol).length), expected.notes[index]);
    const position = expected.anchors[index]!;
    const children = paragraphs[position.paragraph]!.childNodes;
    assert.ok(children.includes(anchor));
    assert.equal(children.slice(0, children.indexOf(anchor)).map(text).join("").length, position.offset);
    anchor.childNodes = [];
  }
  assert.equal(nodes.filter(node => attr(node, "class") === "sdfootnoteanc").length, 0);
  assert.deepEqual(paragraphs.map(text), expected.paragraphs);
}

// Semantic expectations from recorded WASM source rereads. Direct WASM HTML
// export is unavailable. Writer-style diagnostic anchors reimport as editable
// notes; exact source bodies and ordinary paragraph tails must survive.
for (const route of ["async", "sync", "file", "command"] as const)
for (const sample of reference.cases) {
  if ((route === "file" || route === "command") && sample.name !== "endnote-pair") continue;
  it(`preserves linked ODT ${sample.name} in HTML (${route})`, async () => {
    const input = fixture(sample.name), original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.odt"];
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    if (route === "async" || route === "sync") {
      const files = new Map([["/input.odt", input]]);
      const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      verify(files.get("/input.html")!, sample);
      assert.deepEqual(files.get("/input.odt"), original);
      assert.deepEqual([...files.keys()].sort(), ["/input.html", "/input.odt"]);
    } else {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.odt", input);
        const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
        assert.equal(result.exitCode, 0);
        verify(await readFuseFile(fs, "/input.html"), sample);
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "input.odt"]);
      } finally {await fs.destroy();}
    }
  });
}

for (const run of [runSofficeCli, runSofficeCliSync]) it(`keeps repeated ODT endnotes and escaped text in order (${run.name})`, async () => {
  const note = (body: string) => `<text:note text:note-class="endnote"><text:note-citation>99</text:note-citation><text:note-body><text:p>${body}</text:p></text:note-body></text:note>`;
  const input = createStoredZipArchive({"content.xml": encode(`<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><text:p>A${note("First &amp; &lt;note&gt;")}B${note("Second")}C</text:p><text:p>After</text:p></office>`)});
  const files = new Map([["/input.odt", input]]);
  const result = await run(["--convert-to", "html", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/input.html")!, {paragraphs: ["ABC", "After"], anchors: [{paragraph: 0, offset: 1}, {paragraph: 0, offset: 2}], notes: ["First & <note>", "Second"]});
});

for (const failure of ["output limit", "cancel"] as const) it(`keeps ODT endnote HTML atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel endnote HTML"), scratch = new Set<unknown>();
  const input = fixture("endnote-pair"), previous = encode("previous HTML");
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 16384); return fs.write!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.html", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(["--convert-to", "html", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "input.odt"]);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const) it(`preserves multiline endnotes alongside footnotes (${route})`, async () => {
  const note = (kind: string, body: string) => `<text:note text:note-class="${kind}"><text:note-citation>99</text:note-citation><text:note-body>${body}</text:note-body></text:note>`;
  const input = createStoredZipArchive({"content.xml": encode(`<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><text:p>A${note("endnote", "<text:p>First &amp; &lt;note&gt;<text:line-break/>next</text:p><text:p>Last.</text:p>")}B${note("footnote", "<text:p>Footnote.</text:p>")}C</text:p></office>`)});
  const args = ["--convert-to", "html", "/input.odt"];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.odt", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr); output = files.get("/input.html")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
      assert.equal(result.exitCode, 0); output = await readFuseFile(fs, "/input.html");
    } finally {await fs.destroy();}
  }
  const nodes = [...elements(parse(decode(output)))];
  for (const [kind, body] of [["endnote", "First & <note>next"], ["footnote", "Footnote."]]) {
    const anchor = nodes.find(node => attr(node, "class") === `sd${kind}anc`);
    const symbol = nodes.find(node => attr(node, "class") === `sd${kind}sym`);
    assert.ok(anchor); assert.ok(symbol);
    assert.equal(attr(anchor, "href"), `#${attr(symbol, "name")}`);
    assert.equal(attr(symbol, "href"), `#${attr(anchor, "name")}`);
    assert.equal(text(symbol.parentNode!).slice(text(symbol).length), body);
    anchor.childNodes = [];
  }
  assert.deepEqual(nodes.filter(node => node.tagName === "p" && node.parentNode?.nodeName === "body").map(text), ["ABC"]);
  assert.ok(nodes.some(node => node.tagName === "p" && text(node) === "Last."));
  assert.equal(nodes.filter(node => node.tagName === "br").length, 1);
});
