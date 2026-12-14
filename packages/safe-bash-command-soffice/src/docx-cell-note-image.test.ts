import assert from "node:assert/strict";
import {it} from "node:test";
import {encodePng} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const drawing = '<w:drawing><wp:inline><wp:extent cx="609600" cy="304800"/><a:blip r:embed="pic"/></wp:inline></w:drawing>';
const pixels = encodePng({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255)});
function document(kind: "footnote" | "endnote", unnumbered = false, before = false, separate = false, ids = [7]) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const body = ids.map(id => {
    const note = `<w:${kind}Reference w:id="${id}"/>`;
    const parts = before ? [drawing, note] : [note, drawing];
    return `<w:r><w:t>Before${id}</w:t>${parts.join(separate ? '</w:r><w:r>' : '')}<w:t>After${id}</w:t></w:r>`;
  }).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}" xmlns:r="${r}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="8640"/></w:tblGrid><w:tr><w:tc><w:p>${body}</w:p></w:tc></w:tr></w:tbl><w:sectPr>${unnumbered ? '<w:endnotePr><w:numFmt w:val="none"/></w:endnotePr>' : ''}</w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="${r}/${kind}s" Target="${kind}s.xml"/><Relationship Id="pic" Target="media/pic.png"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}">${[4, 7].map(id => `<w:${kind} w:id="${id}"><w:p><w:r><w:${kind}Ref/><w:t>Body${id}</w:t></w:r></w:p></w:${kind}>`).join("")}</w:${kind}s>`),
    "word/media/pic.png": pixels
  });
}
function flow(node: XmlElement): string {
  if (node.localName === "frame") return "[IMAGE]";
  if (node.localName === "note") return "[NOTE]";
  return node.content.map(part => part.kind === "element" ? flow(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, kind: "footnote" | "endnote", unnumbered = false, before = false, ids = [7], expectedFlow = ids.map(id => `Before${id}${before ? "[IMAGE][NOTE]" : "[NOTE][IMAGE]"}After${id}`).join("")) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const cell = nodes.find(node => node.localName === "table-cell")!;
  const notes = [...elements(cell)].filter(node => node.localName === "note");
  assert.equal(notes.length, new Set(ids).size);
  assert.deepEqual(notes.map(note => attr(note, "note-class")), notes.map(() => kind));
  assert.deepEqual(notes.map(note => note.children[0]!.text), unnumbered ? notes.map(() => "") : (kind === "footnote" ? ["1", "2"] : ["i", "ii"]).slice(0, notes.length));
  assert.deepEqual(notes.map(note => [...elements(note.children[1]!)].map(node => node.text).join("")), [...new Set(ids)].map(id => `Body${id}`));
  assert.equal(new Set(notes.map(note => attr(note, "id"))).size, notes.length);
  const references = nodes.filter(node => node.localName === "note-ref");
  assert.equal(references.length, ids.length - notes.length);
  for (const reference of references) {
    assert.equal(attr(reference, "ref-name"), attr(notes[0]!, "id"));
    assert.equal(reference.text, "i");
  }
  if (!references.length) assert.equal(flow(cell), expectedFlow);
  const images = [...elements(cell)].filter(node => node.localName === "image");
  assert.equal(images.length, ids.length);
  for (const image of images) assert.deepEqual(entries.get(attr(image, "href")!), pixels);
}
for (const [kind, unnumbered] of [["footnote", false], ["endnote", false], ["endnote", true]] as const)
for (const before of [false, true]) for (const separate of [false, true]) it(`resolves a cell ${kind} once when scanning an image (unnumbered=${unnumbered}, before=${before}, separate=${separate})`, async () => {
  const input = document(kind, unnumbered, before, separate), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, kind, unnumbered, before);
  assert.deepEqual(input, original);
});
for (const before of [false, true]) for (const boundary of ["start", "end", "empty"] as const)
it(`orders consecutive empty notes and images at paragraph ${boundary} (image first=${before})`, async () => {
  const entries = readZipArchiveEntries(document("endnote", true, before, false, [7, 4]));
  let xml = decode(entries.get("word/document.xml"));
  for (const text of ["Before7", "After7", "Before4", "After4"]) xml = xml.replace(`<w:t>${text}</w:t>`, "");
  if (boundary === "start") xml = xml.replace("</w:p>", "<w:r><w:t>Après.</w:t></w:r></w:p>");
  if (boundary === "end") xml = xml.replace("<w:p>", "<w:p><w:r><w:t>Précédent.</w:t></w:r>");
  entries.set("word/document.xml", encode(xml));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const flow = (boundary === "end" ? "Précédent." : "") + (before ? "[IMAGE][NOTE]" : "[NOTE][IMAGE]").repeat(2) + (boundary === "start" ? "Après." : "");
  inspect(files.get("/source.odt")!, "endnote", true, before, [7, 4], flow);
  assert.deepEqual(input, original);
});
for (const [kind, ids] of [["footnote", [7, 4]], ["endnote", [7, 4]], ["endnote", [7, 7]]] as const)
it(`distinguishes cell ${kind} source anchors from prefix rereads (${ids})`, async () => {
  const files = new Map([["/source.docx", document(kind, false, false, true, [...ids])]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, kind, false, false, [...ids]);
});
for (const [kind, ids, error] of [["footnote", [7, 7], "Unsupported DOCX footnote reference"], ["footnote", [9], "Missing referenced DOCX footnote"], ["endnote", [9], "Missing referenced DOCX endnote"]] as const)
it(`rejects invalid ${kind} anchors before pictures (${ids})`, async () => {
  const input = document(kind, false, false, true, [...ids]), original = input.slice(), saved = encode("previous ODT");
  const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(error), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
  assert.deepEqual(input, original);
});
for (const kind of ["footnote", "endnote"] as const)
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps cell-note-picture ODT IO bounded and publication atomic (${kind}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(kind, kind === "endnote", false, true, [7, 4]), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('<draw:frame')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      if (mode === "publish") throw failure;
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), kind, kind === "endnote", false, [7, 4]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
