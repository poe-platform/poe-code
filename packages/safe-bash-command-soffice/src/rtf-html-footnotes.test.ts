import assert from "node:assert/strict";
import {it} from "node:test";
import {parse, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-docx-footnotes.json" with {type: "json"};

// Recorded WASM 2.7.2 RTF imports supply the note/body text. Writer's paired
// anchors preserve those typed notes on HTML reread; direct WASM HTML export
// is unavailable, so this checks content and links rather than canonical markup.
type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: Element, name: string) => node.attrs.find(a => a.name === name)?.value;
function elements(node: Node): Element[] {
  return [...("tagName" in node ? [node] : []), ...("childNodes" in node ? node.childNodes.flatMap(elements) : [])];
}
function text(node: Node): string {
  if ("tagName" in node) {
    if (attr(node, "class") === "sdfootnoteanc") return "[NOTE]";
    if (attr(node, "class") === "sdfootnotesym") return "";
    if (node.tagName === "br") return "\n";
  }
  return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
}
function inspect(bytes: Uint8Array) {
  const all = elements(parse(new TextDecoder().decode(bytes)));
  const anchors = all.filter(node => attr(node, "class") === "sdfootnoteanc");
  assert.equal(all.filter(node => attr(node, "class") === "sdendnoteanc").length, 0);
  const targets = all.flatMap(node => [attr(node, "name"), attr(node, "id")].filter(value => value !== undefined));
  assert.equal(new Set(targets).size, targets.length);
  const bodies: Element[] = [];
  const notes = anchors.map((anchor, index) => {
    assert.equal(anchor.childNodes.map(text).join(""), String(index + 1));
    const symbol = all.find(node => `#${attr(node, "name")}` === attr(anchor, "href"));
    assert.ok(symbol, "reference resolves to a note symbol");
    assert.equal(attr(symbol, "class"), "sdfootnotesym");
    assert.equal(attr(symbol, "href"), `#${attr(anchor, "name")}`);
    assert.equal(symbol.childNodes.map(text).join(""), String(index + 1));
    const body = all.find(node => node.tagName === "div" && elements(node).includes(symbol));
    assert.ok(body, "note body is separate from ordinary paragraphs");
    bodies.push(body);
    return elements(body).filter(node => node.tagName === "p").map(text);
  });
  assert.equal(all.filter(node => attr(node, "class") === "sdfootnotesym").length, notes.length);
  const body = all.filter(node => (node.tagName === "p" || node.tagName === "td") && !bodies.some(note => elements(note).includes(node))).map(text);
  return {body, notes};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

const samples = [...recorded.records,
  {name: "empty", rtf: "{\\rtf1 A{\\chftn{\\*\\footnote\\chftn}}B}", body: ["A[NOTE]B"], notes: [[""]]},
  {name: "paragraphs", rtf: "{\\rtf1 A{\\chftn{\\footnote\\chftn One\\par\\par Two\\line lines\\tab end\\par}}B}", body: ["A[NOTE]B"], notes: [["One", "", "Two\nlines\tend"]]},
  {name: "Unicode and escaping", rtf: "{\\rtf1 A{\\chftn{\\footnote\\chftn " + "&".repeat(1023) + "\\u-10179?{\\u-8704?}\\u30028? <html>}}B}", body: ["A[NOTE]B"], notes: [["&".repeat(1023) + "😀界 <html>"]]},
  {name: "hidden destination", rtf: "{\\rtf1 A{\\*\\unknown{\\footnote secret}}B}", body: ["AB"], notes: []},
  {name: "table anchor", rtf: "{\\rtf1\\trowd\\cellx3000 A{\\chftn{\\footnote\\chftn Note}}B\\cell\\row}", body: ["A[NOTE]B"], notes: [["Note"]]}
];
for (const route of ["file", "sync"] as const) for (const sample of samples)
it(`preserves RTF HTML footnote bindings: ${sample.name} (${route})`, async t => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "html", "/input.rtf"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(inspect(route === "sync" ? files.get("/input.html")! : await readFuseFile(fs, "/input.html")), {body: sample.body, notes: sample.notes});
  assert.deepEqual(input, original);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["async", "command"] as const) it(`preserves footnotes through the ${route} route`, async t => {
  const sample = recorded.records.find(sample => sample.name === "footnote-pair")!;
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--headless", "--convert-to", "html", "/input.rtf"];
  const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(inspect(route === "async" ? files.get("/input.html")! : await readFuseFile(fs, "/input.html")), {body: sample.body, notes: sample.notes});
});

it("resets note numbering and bodies between files", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const batch = recorded.records.filter(sample => ["footnote-pair", "none-plain", "footnote-starred"].includes(sample.name));
  for (const sample of batch) await writeFuseFile(fs, `/${sample.name}.rtf`, encode(sample.rtf));
  assert.equal((await runSofficeFileCli(["--convert-to", "html", ...batch.map(sample => `/${sample.name}.rtf`)], {filesystem: fs, ...sinks})).exitCode, 0);
  for (const sample of batch) assert.deepEqual(inspect(await readFuseFile(fs, `/${sample.name}.html`)), {body: sample.body, notes: sample.notes});
});

for (const mode of ["success", "malformed", "nested", "input limit", "output limit", "cancel", "publish"] as const)
it(`bounds RTF HTML notes and keeps output atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = encode(mode === "malformed" ? "{\\rtf1 A{\\footnote Note" : mode === "nested" ? "{\\rtf1 A{\\footnote Note{\\footnote Nested}}}" : "{\\rtf1 A{\\chftn{\\footnote\\chftn " + "&".repeat(32768) + "}}B}");
  const saved = encode("previous HTML"), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (mode === "cancel" && new TextDecoder().decode(bytes).includes("sdfootnotesym")) controller.abort(failure);
    return write.call(this, position, bytes);
  });
  const filesystem = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.html", saved);
  const operation = runSofficeFileCli(["--convert-to", "html", "/input.rtf"], {filesystem, signal: controller.signal,
    stdout: sinks.stdout, stderr: {async write() {}}, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 100} : {}});
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(backing, "/input.html")), {body: ["A[NOTE]B"], notes: [["&".repeat(32768)]]});
  } else {
    if (mode === "malformed" || mode === "nested") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.html"), saved);
  }
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.html", "input.rtf"]);
});
