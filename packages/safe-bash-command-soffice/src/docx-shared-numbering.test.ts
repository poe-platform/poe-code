import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {DocxNumbering} from "./retained-docx-numbering.js";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function document(shared = true, start = 1, override?: number, items = [[1, 0], [2, 0], [1, 0], [2, 0]]) {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const levels = [0, 1].map(level => `<w:lvl w:ilvl="${level}"><w:start w:val="${level ? 3 : start}"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${level ? "%1.%2." : "%1."}"/><w:suff w:val="space"/></w:lvl>`).join("");
  const paragraphs = items.map(([id, level], index) => `<w:p><w:pPr><w:numPr><w:numId w:val="${id}"/><w:ilvl w:val="${level}"/></w:numPr></w:pPr><w:r><w:t>Item ${index + 1}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${w}><w:body>${paragraphs}</w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering ${w}><w:abstractNum w:abstractNumId="1">${levels}</w:abstractNum>${shared ? "" : `<w:abstractNum w:abstractNumId="99">${levels}</w:abstractNum>`}<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="${shared ? 1 : 99}"/>${override === undefined ? "" : `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${override}"/></w:lvlOverride>`}</w:num></w:numbering>`)
  });
}
function verifyOdt(bytes: Uint8Array, shared: boolean, numbers: readonly number[]) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(bytes).get("content.xml")), {retainContent: true}))];
  const lists = nodes.filter(node => node.localName === "list");
  assert.equal(lists.length, shared ? 1 : 4);
  const text = (node: XmlElement): string => node.localName === "s" ? " " : node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), ["Item 1", "Item 2", "Item 3", "Item 4"], "labels stay editable, outside paragraph text");
  if (shared) {
    assert.deepEqual(lists[0]!.children.map(item => attr(item, "start-value")), numbers.map((number, index) => !index || number !== numbers[index - 1]! + 1 ? String(number) : undefined));
  } else {
    assert.equal(attr(lists[2]!, "continue-list"), attr(lists[0]!, "id"));
    assert.equal(attr(lists[3]!, "continue-list"), attr(lists[1]!, "id"));
    assert.deepEqual(lists.map(list => attr(list.children[0]!, "start-value")), [String(numbers[0]), String(numbers[1]), undefined, undefined]);
  }
}

// Recorded LibreOffice WASM 2.7.2 direct PDF and ODT-reread controls.
const cases = [
  [true, 1, undefined, [1, 2, 3, 4]], [true, 1, 1, [1, 1, 2, 3]], [true, 1, 7, [1, 7, 8, 9]],
  [true, 27, undefined, [27, 28, 29, 30]], [true, 27, 1, [27, 1, 2, 3]], [true, 27, 7, [27, 7, 8, 9]],
  [false, 1, undefined, [1, 1, 2, 2]], [false, 1, 1, [1, 1, 2, 2]], [false, 1, 7, [1, 7, 2, 8]],
  [false, 27, undefined, [27, 27, 28, 28]], [false, 27, 1, [27, 1, 28, 2]], [false, 27, 7, [27, 7, 28, 8]]
] as const;
for (const route of ["async PDF", "sync PDF", "ODT"] as const) for (const [shared, start, override, numbers] of cases) it(`preserves ${shared ? "shared" : "distinct"} abstract counters, start ${start}, override ${override} (${route})`, async () => {
  const input = document(shared, start, override), original = input.slice(), files = new Map([["/source.docx", input]]);
  const args = ["--convert-to", route === "ODT" ? "odt" : "pdf", "/source.docx"];
  const result = route === "sync PDF" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  if (route === "ODT") verifyOdt(files.get("/source.odt")!, shared, numbers);
  else assert.equal(PdfDocument.load(files.get("/source.pdf")!).extractText().trim(), numbers.map((number, index) => `${number}. Item ${index + 1}`).join("\n"));
});

for (const sync of [false, true]) it(`shares nested counters and applies an instance restart once (${sync ? "sync" : "async"})`, async () => {
  const input = document(true, 1, 7, [[1, 0], [1, 1], [2, 1], [2, 0], [1, 1], [1, 0], [2, 1], [2, 0]]);
  const files = new Map([["/source.docx", input]]), args = ["--convert-to", "pdf", "/source.docx"];
  const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/source.pdf")!).extractText().trim(), ["1", "1.3", "1.4", "7", "7.3", "8", "8.3", "9"].map((label, index) => `${label}. Item ${index + 1}`).join("\n"));
});

for (const mode of ["file", "command", "cancel", "storage"] as const) it(`bounds shared counter I/O and preserves atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(true, 1, 7), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let visited = 0, diagnostic = "", opened = 0;
  const next = DocxNumbering.prototype.next;
  t.mock.method(DocxNumbering.prototype, "next", async function(this: DocxNumbering, ...args: Parameters<typeof next>) {
    visited++;
    const result = await next.apply(this, args);
    if (visited === 3 && mode === "cancel") controller.abort(failure);
    return result;
  });
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (visited === 3 && mode === "storage") throw failure;
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--convert-to", "odt", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...io});
    if (mode === "cancel") await assert.rejects(async () => await pending, error => error === failure);
    else assert.equal((await pending).exitCode, mode === "storage" ? 1 : 0, diagnostic);
    if (mode === "file" || mode === "command") verifyOdt(await readFuseFile(backing, "/source.odt"), true, [1, 7, 8, 9]);
    else assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.ok(visited >= 3); assert.ok(opened > 0); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
