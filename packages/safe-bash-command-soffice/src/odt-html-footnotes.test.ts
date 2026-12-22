import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parse, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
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
const fixture = (pair: boolean) => new Uint8Array(readFileSync(new URL(pair ? "./fixtures/odt-html-footnotes/footnote-pair.odt" : "./fixtures/odt-html-footnotes/footnote-plain.odt", import.meta.url)));

// Source ODT and typed-note rereads recorded with Matbee LibreOffice WASM 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Direct WASM HTML export is
// unavailable. Writer-style diagnostic HTML reimports with these exact footnote
// structure. ODT note text comes from the unchanged source and its typed rereads,
// not the DOCX-derived diagnostic bodies. This is not canonical HTML parity.
function verify(bytes: Uint8Array, pair: boolean) {
  const nodes = [...elements(parse(decode(bytes)))];
  const anchors = nodes.filter(node => attr(node, "class") === "sdfootnoteanc");
  const names = nodes.flatMap(node => [attr(node, "id"), attr(node, "name")].filter(value => value !== undefined));
  assert.equal(new Set(names).size, names.length);
  assert.equal(nodes.filter(node => node.tagName === "p").length, pair ? 5 : 3);
  const symbols = nodes.filter(node => attr(node, "class") === "sdfootnotesym");
  const bodies = ["FOOTNOTE MARKER", ...(pair ? ["FOOTNOTE SECOND"] : [])];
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
  assert.deepEqual(paragraphs.map(text), ["Before 1after.", "Second body paragraph.", ...(pair ? ["Later 2after."] : [])]);
  assert.equal(nodes.filter(node => attr(node, "class") === "sdendnoteanc").length, 0);
}
for (const route of ["async", "sync", "file", "command"] as const)
for (const pair of route === "async" || route === "sync" ? [false, true] : [true])
it(`preserves linked ODT footnotes (${route}, ${pair ? "pair" : "plain"})`, async () => {
  const input = fixture(pair), original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.odt"];
  assert.equal(createHash("sha256").update(input).digest("hex"), pair ? "3d0ec842acb101a2bc29701ad0923376c2338393fc6823b881bf6b89d18fe41e" : "21fc0b84822f15948d2341be97f810c82ecbbfa79d0646ff3e222fa77984ccf0");
  if (route === "async" || route === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    verify(files.get("/input.html")!, pair);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.html", "/input.odt"]);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0);
      verify(await readFuseFile(fs, "/input.html"), pair);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "input.odt"]);
    } finally {await fs.destroy();}
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
function document(table = false, body = "First &amp; &lt;note&gt;<text:line-break/>next<text:s text:c=\"2\"/>word<text:tab/>last") {
  const note = (text: string) => `<text:note text:note-class="footnote"><text:note-citation>stale-99</text:note-citation><text:note-body><text:p>${text}</text:p><text:p>Last paragraph.</text:p></text:note-body></text:note>`;
  const paragraph = `<text:p>Before ${note(body)} between ${note("Second note.")} after.</text:p>`;
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text>${table ? `<table:table><table:table-row><table:table-cell>${paragraph}</table:table-cell></table:table-row></table:table>` : paragraph}</office:text></office:body></office:document-content>`)});
}
for (const run of [runSofficeCli, runSofficeCliSync]) {
  it(`keeps the recorded no-note control unchanged (${run.name})`, async () => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-html-footnotes/none-plain.odt", import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), "d50d867cfa905911288852820fa7b5c14d64f306216ec6c3109074c588387d1e");
    const files = new Map([["/input.odt", input]]);
    assert.equal((await run(["--convert-to", "html", "/input.odt"], files)).exitCode, 0);
    assert.equal(decode(files.get("/input.html")), '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>input</title></head><body>\n<p>Before after.</p>\n<p>Second body paragraph.</p>\n</body></html>\n');
  });
  for (const table of [false, true]) it(`preserves same-paragraph notes, breaks and escaped text (${run.name}, table=${table})`, async () => {
    const files = new Map([["/input.odt", document(table)]]);
    const result = await run(["--convert-to", "html", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const html = decode(files.get("/input.html")), nodes = [...elements(parse(html))];
    assert.deepEqual(nodes.filter(node => node.tagName === (table ? "td" : "p") && (table || node.parentNode?.nodeName === "body")).map(text), ["Before 1 between 2 after."]);
    assert.deepEqual(nodes.filter(node => node.tagName === "p" && node.parentNode?.nodeName === "div").map(text), ["1First & <note>next  word\tlast", "Last paragraph.", "2Second note.", "Last paragraph."]);
    assert.ok(html.includes("First &amp; &lt;note&gt;<br>next"), html);
    assert.ok(!html.includes("stale-99"));
  });
}
for (const mode of ["success", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps ODT note HTML bounded and atomic on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(mode), scratch = new Set<unknown>();
  const body = "é &amp; &lt;detail&gt; ".repeat(1400), input = document(false, body), previous = encode("previous HTML");
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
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
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.html", previous);
    const pending = runSofficeFileCli(["--convert-to", "html", "/input.odt"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    if (mode === "success") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const nodes = [...elements(parse(decode(await readFuseFile(fs, "/input.html"))))];
      assert.equal(text(nodes.find(node => attr(node, "class") === "sdfootnotesym")!.parentNode!), "1" + "é & <detail> ".repeat(1400));
    } else if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(pending, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === reason);
    if (["success", "storage failure", "cancel storage"].includes(mode)) assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    if (mode !== "success") assert.deepEqual(await readFuseFile(fs, "/input.html"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "input.odt"]);
  } finally {await fs.destroy();}
});
