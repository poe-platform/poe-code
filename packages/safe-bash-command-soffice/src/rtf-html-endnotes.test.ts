import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parse, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-note-txt.json" with {type: "json"};

type Node = DefaultTreeAdapterMap["node"];
function* elements(node: Node): Generator<DefaultTreeAdapterMap["element"]> {
  if ("tagName" in node) yield node;
  if ("childNodes" in node) for (const child of node.childNodes) yield* elements(child);
}
const attr = (node: DefaultTreeAdapterMap["element"], name: string) => node.attrs.find(attribute => attribute.name === name)?.value;
const text = (node: Node): string => node.nodeName === "#text" ? (node as DefaultTreeAdapterMap["textNode"]).value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

// Reuse the unchanged RTF sources recorded with Matbee LibreOffice WASM 2.7.2.
// Source and Writer-style diagnostic HTML rereads retain these bound endnotes.
// Direct WASM HTML export is unavailable: this checks content and links, not
// canonical HTML bytes, formatting, or PDF parity.
function verify(bytes: Uint8Array, bodies: string[], ordinary: string[]) {
  const nodes = [...elements(parse(decode(bytes)))];
  const anchors = nodes.filter(node => attr(node, "class") === "sdendnoteanc");
  const symbols = nodes.filter(node => attr(node, "class") === "sdendnotesym");
  assert.equal(anchors.length, bodies.length, decode(bytes));
  assert.equal(symbols.length, bodies.length);
  const names = nodes.flatMap(node => [attr(node, "id"), attr(node, "name")].filter(value => value !== undefined));
  assert.equal(new Set(names).size, names.length);
  for (const [index, anchor] of anchors.entries()) {
    const target = attr(anchor, "href")!.slice(1);
    const symbol = symbols.find(node => attr(node, "name") === target);
    assert.ok(symbol, `unresolved endnote ${target}`);
    assert.equal(attr(symbol, "href"), `#${attr(anchor, "name")}`);
    assert.equal(text(anchor), text(symbol));
    assert.equal(text(symbol.parentNode!).slice(text(symbol).length), bodies[index]);
  }
  assert.equal(nodes.filter(node => attr(node, "class") === "sdfootnoteanc").length, 0);
  const paragraphs = nodes.filter(node => node.tagName === "p" && node.parentNode?.nodeName === "body");
  if (anchors.length) assert.deepEqual(paragraphs.map(text), [
    `Before ${text(anchors[0]!)}after.`, "Second body paragraph.",
    ...(anchors.length === 2 ? [`Second reference ${text(anchors[1]!)}.`] : [])
  ]);
  // Remove references before comparing ordinary body text: labels are not prose.
  for (const anchor of anchors) anchor.childNodes = [];
  assert.deepEqual(paragraphs.map(text), ordinary);
}

for (const route of ["async", "sync", "file", "command"] as const)
for (const sample of reference.cases.filter(sample => ["endnote-plain", "endnote-pair", "none-plain"].includes(sample.name))) {
  if ((route === "file" || route === "command") && sample.name !== "endnote-pair") continue;
  it(`preserves linked RTF ${sample.name} in HTML (${route})`, async () => {
    const input = encode(sample.source), original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.rtf"];
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const pair = sample.name.endsWith("pair"), none = sample.name === "none-plain";
    const bodies = none ? [] : ["Before Base after", ...(pair ? ["Second note."] : [])];
    const ordinary = none ? ["Before after."] : ["Before after.", "Second body paragraph.", ...(pair ? ["Second reference ."] : [])];
    if (route === "async" || route === "sync") {
      const files = new Map([["/input.rtf", input]]);
      const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      verify(files.get("/input.html")!, bodies, ordinary);
      assert.deepEqual(files.get("/input.rtf"), original);
      assert.deepEqual([...files.keys()].sort(), ["/input.html", "/input.rtf"]);
    } else {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.rtf", input);
        const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
        assert.equal(result.exitCode, 0);
        verify(await readFuseFile(fs, "/input.html"), bodies, ordinary);
        assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "input.rtf"]);
      } finally {await fs.destroy();}
    }
  });
}

for (const run of [runSofficeCli, runSofficeCliSync]) it(`keeps escaped endnote text and following body separate (${run.name})`, async () => {
  const input = encode(String.raw`{\rtf1 Before {\super\chftn{\*\footnote\ftnalt\chftn First & <note>\line next\par Last.}}after.\par Following.\par}`);
  const files = new Map([["/input.rtf", input]]);
  const result = await run(["--convert-to", "html", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parse(decode(files.get("/input.html"))))];
  const symbol = nodes.find(node => attr(node, "class") === "sdendnotesym");
  assert.ok(symbol);
  assert.deepEqual(nodes.filter(node => node.tagName === "p").map(text), ["Before " + text(symbol) + "after.", "Following.", text(symbol) + "First & <note>next", "Last."]);
  assert.ok(nodes.some(node => node.tagName === "br"));
});

for (const failure of ["output limit", "cancel"] as const) it(`keeps RTF endnote HTML atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel endnote HTML"), scratch = new Set<unknown>();
  const input = encode(reference.cases.find(sample => sample.name === "endnote-pair")!.source), previous = encode("previous HTML");
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.html", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(["--convert-to", "html", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  } finally {await fs.destroy();}
});
