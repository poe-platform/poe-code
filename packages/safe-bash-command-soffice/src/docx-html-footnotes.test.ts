import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parse, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

type Node = DefaultTreeAdapterMap["node"];
function* elements(node: Node): Generator<DefaultTreeAdapterMap["element"]> {
  if ("tagName" in node) yield node;
  if ("childNodes" in node) for (const child of node.childNodes) yield* elements(child);
}
const attr = (node: DefaultTreeAdapterMap["element"], name: string) => node.attrs.find(attribute => attribute.name === name)?.value;
const text = (node: Node): string => node.nodeName === "#text" ? (node as DefaultTreeAdapterMap["textNode"]).value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (pair: boolean) => new Uint8Array(readFileSync(new URL(pair ? "./fixtures/docx-html-footnotes/pair.docx" : "./fixtures/docx-ruby-notes/ruby-next-footnote-plain.docx", import.meta.url)));

// Source DOCX and typed-note rereads recorded with Matbee LibreOffice WASM 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Direct WASM HTML export is
// unavailable. Writer-style diagnostic HTML reimports with these exact footnote
// bodies and bindings; this is a semantic contract, not canonical HTML bytes.
function verify(bytes: Uint8Array, pair: boolean) {
  const nodes = [...elements(parse(decode(bytes)))];
  const anchors = nodes.filter(node => attr(node, "class") === "sdfootnoteanc");
  const symbols = nodes.filter(node => attr(node, "class") === "sdfootnotesym");
  const bodies = ["Before Base after", ...(pair ? ["Second note."] : [])];
  assert.equal(anchors.length, bodies.length, decode(bytes));
  assert.equal(symbols.length, bodies.length);
  for (const [index, anchor] of anchors.entries()) {
    const target = attr(anchor, "href")!.slice(1);
    const symbol = symbols.find(node => attr(node, "name") === target)!;
    assert.ok(symbol, `unresolved note ${target}`);
    assert.equal(text(anchor), String(index + 1));
    assert.equal(text(symbol), String(index + 1));
    assert.equal(attr(symbol, "href"), `#${attr(anchor, "name")}`);
    assert.equal(text(symbol.parentNode!).slice(text(symbol).length), bodies[index]);
  }
  const paragraphs = nodes.filter(node => node.tagName === "p" && node.parentNode?.nodeName === "body");
  assert.deepEqual(paragraphs.map(text), ["Before 1after.", "Second body paragraph.", ...(pair ? ["Second reference 2."] : [])]);
  assert.equal(nodes.filter(node => attr(node, "class") === "sdendnoteanc").length, 0);
}
for (const route of ["async", "sync", "file", "command"] as const)
for (const pair of route === "async" || route === "sync" ? [false, true] : [true])
it(`preserves linked DOCX footnotes (${route}, ${pair ? "pair" : "plain"})`, async () => {
  const input = fixture(pair), original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.docx"];
  if (route === "async" || route === "sync") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    verify(files.get("/input.html")!, pair);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.html"]);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0);
      verify(await readFuseFile(fs, "/input.html"), pair);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.html"]);
    } finally {await fs.destroy();}
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
function document(reference = '<w:r><w:footnoteReference w:id="42"/></w:r>', notes = '<w:footnote w:id="42"><w:p><w:r><w:footnoteRef/><w:t>First &amp; &lt;note&gt;</w:t><w:br/><w:t>next</w:t></w:r></w:p><w:p><w:r><w:t>Last paragraph.</w:t></w:r></w:p></w:footnote>', table = false) {
  const paragraph = `<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r>${reference}<w:r><w:t xml:space="preserve"> after.</w:t></w:r></w:p>`;
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="notes/custom.xml"/></Relationships>'),
    "word/notes/custom.xml": encode(`<w:footnotes ${namespace}>${notes}</w:footnotes>`)
  });
}
for (const route of ["async", "sync"] as const) {
  for (const table of [false, true]) it(`preserves note paragraph boundaries and XML text (${route}, table=${table})`, async () => {
    const files = new Map([["/input.docx", document(undefined, undefined, table)]]), args = ["--convert-to", "html", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const html = decode(files.get("/input.html"));
    assert.ok(html.includes('First &amp; &lt;note&gt;<br>next</p><p>Last paragraph.</p>'), html);
    assert.equal([...elements(parse(html))].filter(node => attr(node, "class") === "sdfootnoteanc").length, 1);
  });
  it(`omits unreferenced note bodies (${route})`, async () => {
    const files = new Map([["/input.docx", document("")]]), args = ["--convert-to", "html", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const nodes = [...elements(parse(decode(files.get("/input.html"))))];
    assert.deepEqual(nodes.filter(node => node.tagName === "p").map(text), ["Before  after."]);
  });
}
for (const mode of ["missing note", "duplicate id", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps linked HTML bounded and atomic on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(mode), scratch = new Set<unknown>();
  const input = mode === "missing note" ? document(undefined, "") : mode === "duplicate id" ? document(undefined, '<w:footnote w:id="42"/><w:footnote w:id="42"/>') : fixture(true);
  const saved = encode("previous HTML");
  let reached = false, stderr = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('class="sdfootnotesym"')) {
      reached = true;
      if (mode === "storage failure") throw reason;
      if (mode === "cancel storage") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 16384); return fs.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.html", saved);
    const pending = runSofficeFileCli(["--convert-to", "html", "/input.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    if (mode === "missing note" || mode === "duplicate id" || mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(stderr.includes(mode === "missing note" ? "Missing referenced DOCX footnote" : mode === "duplicate id" ? "duplicate DOCX footnote" : mode), stderr);
    } else await assert.rejects(pending, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === reason);
    if (mode === "storage failure" || mode === "cancel storage") assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.html"]);
  } finally {await fs.destroy();}
});

for (const route of ["async", "sync"] as const) it(`binds same-run references in document order (${route})`, async () => {
  const input = document('<w:r><w:footnoteReference w:id="42"/><w:t xml:space="preserve"> between </w:t><w:footnoteReference w:id="7"/></w:r>',
    '<w:footnote w:id="7"><w:p><w:r><w:footnoteRef/><w:t>Second</w:t></w:r></w:p></w:footnote><w:footnote w:id="42"><w:p><w:r><w:footnoteRef/><w:t>First</w:t></w:r></w:p></w:footnote>');
  const files = new Map([["/input.docx", input]]), args = ["--convert-to", "html", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parse(decode(files.get("/input.html"))))];
  assert.deepEqual(nodes.filter(node => node.tagName === "p").map(text), ["Before 1 between 2 after.", "1First", "2Second"]);
});
