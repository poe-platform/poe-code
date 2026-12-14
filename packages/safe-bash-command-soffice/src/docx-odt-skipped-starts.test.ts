import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function document(starts = [1, 7, 3], override = false) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraphs = [0, 2, 2, 0].map((level, index) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item ${index + 1}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${paragraphs}</w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${starts.map((start, level) => `<w:lvl w:ilvl="${level}"><w:start w:val="${override ? 1 : start}"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${["%1", "%2", "%3"].slice(0, level + 1).join(".")}."/><w:suff w:val="space"/></w:lvl>`).join("")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override ? starts.map((start, level) => `<w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride>`).join("") : ""}</w:num></w:numbering>`)
  });
}
function verify(output: Uint8Array, starts = [1, 7, 3]) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const styles = nodes.filter(node => node.localName === "list-style");
  const lists = nodes.filter(node => node.localName === "list");
  assert.equal(lists.length, 3);
  // Writer needs a shared numbering rule to initialize an unvisited parent.
  assert.equal(styles.length, 1);
  assert.deepEqual(styles[0]!.children.map(level => attr(level, "start-value")), starts.map(String));
  assert.deepEqual(styles[0]!.children.map(level => attr(level, "level")), ["1", "2", "3"]);
  for (const list of lists) assert.equal(attr(list, "style-name"), attr(styles[0]!, "name"));
  assert.equal(lists[1]!.children[0]!.localName, "list-header");
  assert.deepEqual(lists[1]!.children[0]!.children.map(node => node.localName), ["list"]);
  assert.equal(attr(lists[0]!.children[0]!, "start-value"), String(starts[0]));
  assert.equal(attr(lists[2]!.children[0]!, "start-value"), String(starts[2]));
  const text = (node: XmlElement): string => node.localName === "s" ? " " : node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), ["Item 1", "Item 2", "Item 3", "Item 4"]);
}

// Recorded LibreOffice WASM 2.7.2 labels for levels 1/3/3/1:
// 1.,1.1.1.,1.1.2.,2.; 2.,2.2.2.,2.2.3.,3.;
// 1.,1.7.3.,1.7.4.,2.; 27.,27.27.27.,27.27.28.,28.
for (const starts of [[1, 1, 1], [2, 2, 2], [1, 7, 3], [27, 27, 27]]) it(`retains skipped ancestor starts ${starts.join("/")}`, async () => {
  const input = document(starts), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, starts);
  assert.deepEqual(input, original);
});

it("retains skipped ancestor start overrides", async () => {
  const files = new Map([["/source.docx", document([1, 7, 3], true)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps skipped starts bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", definitions = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('text:list-level-style-number text:level="3"')) {
      definitions++;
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
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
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
      verify(await readFuseFile(backing, "/source.odt"));
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(definitions > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
