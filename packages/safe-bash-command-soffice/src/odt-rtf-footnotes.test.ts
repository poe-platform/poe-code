import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import references from "./fixtures/odt-rtf-footnotes/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string, extension = "odt") => new Uint8Array(readFileSync(new URL(`./fixtures/odt-rtf-footnotes/${name}.${extension}`, import.meta.url)));
function text(rtf: string) {
  const bytes = encode(rtf.replaceAll("\\chftn ", "@").replaceAll("\\chftn", "@")), parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  let result = "", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") result += event.value;
    step = parser.next(value);
  }
  return result.trim();
}
function notes(rtf: string) {
  const notes: string[] = [];
  let body = "", at = 0, start = rtf.indexOf("{\\*\\footnote");
  while (start >= 0) {
    body += rtf.slice(at, start);
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0);
    notes.push(rtf.slice(start, end));
    at = end; start = rtf.indexOf("{\\*\\footnote", end);
  }
  return {notes, body: body + rtf.slice(at)};
}
function inspect(rtf: string) {
  const output = notes(rtf);
  assert.equal(rtf.includes("\\ftnalt"), false);
  assert.equal(rtf.split("\\chftn").slice(1).filter(part => !"abcdefghijklmnopqrstuvwxyz".includes(part[0]!)).length, output.notes.length * 2);
  const colorStart = rtf.indexOf("{\\colortbl"), palette = colorStart < 0 ? "" : rtf.slice(colorStart, rtf.indexOf("}", colorStart) + 1);
  return {body: text(output.body), notes: output.notes.map(note => text(`{\\rtf1 ${palette}${note.replace("{\\*\\footnote", "{")}}`))};
}
async function convert(input: Uint8Array, route: "command" | "bytes" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
  let diagnostic = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return decode(route === "bytes" ? files.get("/output/input.rtf")! : await readFuseFile(fs, "/output/input.rtf"));
  } finally {await fs.destroy();}
}

// Original inputs and RTF saves recorded with @matbee/libreoffice-converter
// 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
for (const reference of references) it(`retains recorded linked ODT footnotes (${reference.name})`, async () => {
  const input = fixture(reference.name), recorded = fixture(reference.name, "rtf");
  for (const [bytes, hash] of [[input, reference.odtSHA256], [recorded, reference.rtfSHA256]] as const)
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash);
  assert.deepEqual(inspect(await convert(input)), inspect(decode(recorded)));
});
for (const route of ["bytes", "file"] as const) it(`retains paired footnotes through the ${route} API`, async () => {
  assert.deepEqual(inspect(await convert(fixture("footnote-pair"), route)), inspect(decode(fixture("footnote-pair", "rtf"))));
});
it("keeps synchronous ODT-to-RTF explicitly unsupported and files unchanged", () => {
  const files = new Map([["/input.odt", fixture("footnote-plain")], ["/input.rtf", encode("previous")]]), original = new Map(files);
  const result = runSofficeCliSync(["--convert-to", "rtf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous"), result.stderr);
  assert.deepEqual(files, original);
});
for (const mode of ["input-limit", "output-limit", "cancel"] as const) it(`preserves files and cleanup on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel footnote conversion");
  const input = fixture("footnote-pair"), previous = encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.rtf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 100} : mode === "input-limit" ? {maxInputBytes: input.length - 1} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});
it("keeps adjacent notes, Unicode, escaping and paragraph boundaries", async () => {
  const note = (label: string, body: string) => `<text:note text:note-class="footnote"><text:note-citation>${label}</text:note-citation><text:note-body>${body}</text:note-body></text:note>`;
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Before${note("1", "<text:p>é &amp; &lt;note&gt; {x}</text:p><text:p/><text:p>Second.</text:p>")}${note("2", "<text:p>Other.</text:p>")}after.</text:p></office:text></office:body></office:document-content>`)});
  assert.deepEqual(inspect(await convert(input)), {body: "Before@@after.", notes: ["@é & <note> {x}\n\nSecond.", "@Other."]});
});

it("reopens paired references bound to their distinct bodies in DOCX", async () => {
  const files = new Map([["/input.rtf", encode(await convert(fixture("footnote-pair")))]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/input.docx")!);
  const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
  function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
  const body = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  const notes = parseXml(decode(parts.get("word/footnotes.xml"))).children.filter(node => !attribute(node, "type"));
  const refs = body.filter(node => node.localName === "footnoteReference");
  assert.equal(refs.length, 2);
  assert.equal(notes.length, 2);
  assert.notEqual(attribute(refs[0]!, "id"), attribute(refs[1]!, "id"));
  const bodies = refs.map(ref => {
    const note = notes.filter(note => attribute(note, "id") === attribute(ref, "id"));
    assert.equal(note.length, 1);
    return [...elements(note[0]!)].filter(node => node.localName === "t").map(node => node.text).join("");
  });
  assert.deepEqual(bodies, inspect(decode(fixture("footnote-pair", "rtf"))).notes.map(note => note.slice(1)));
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), inspect(decode(fixture("footnote-pair", "rtf"))).body.replaceAll("@", "").replaceAll("\n", ""));
});
for (const mode of ["storage", "cancel", "publish"] as const) it(`keeps note output atomic on ${mode} failure`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("note write failed");
  const input = fixture("footnote-pair"), previous = encode("previous RTF"), scratch = new Set<unknown>();
  let injected = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("\\*\\footnote")) {
      injected = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "publish") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.rtf", previous);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {filesystem, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "cancel" || mode === "publish") await assert.rejects(pending, error => error === failure);
    else {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(failure.message), diagnostic);}
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});
