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
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement, body = false): string {
  if (body && node.localName === "frame") return "";
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part, body) : "").join("");
}
// Nonempty titles and descriptions remain separate in recorded Writer WASM
// (@matbee/libreoffice-converter 2.7.2) output; absent/empty fields are omitted.
const cases = [
  // Recorded Writer WASM preserves CR, CRLF, LF and tab in each metadata field.
  ...["\r", "\r\n", "\n", "\t"].flatMap(separator => [{title: `a${separator}b`}, {descr: `a${separator}b`}]),
  {}, {title: "Revenue <growth> & costs"}, {descr: "Description only"},
  {title: "Chart title", descr: "Distinct description"}, {title: "Résumé Δ κόστος"}, {title: "", descr: ""},
  {title: "Title - with separator", descr: "Description - with separator"}, {title: "  spaced\tline\nnext  "},
  {descr: "第一行 & second <line>\nFinal line."}, {title: "", descr: "  spaced\tline\nnext  "}, {title: "Title only", descr: ""}
];
function document(metadata: {title?: string; descr?: string}[], anchor = false, names: (string | undefined)[] = metadata.map(() => "Filename is not the title")) {
  const body = metadata.map((entry, index) => `<w:p><w:r><w:t>Before${index}</w:t></w:r><w:r><w:drawing><wp:${anchor ? "anchor" : "inline"} distL="0" distR="0"${anchor ? ' simplePos="0" behindDoc="0"' : ""}><wp:extent cx="609600" cy="304800"/>${anchor ? '<wp:positionH relativeFrom="page"><wp:posOffset>914400</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>914400</wp:posOffset></wp:positionV><wp:wrapNone/>' : ""}<wp:docPr id="${index + 1}" ${names[index] === undefined ? "" : `name="${escape(names[index])}"`}${Object.entries(entry).map(([key, value]) => ` ${key}="${escape(value)}"`).join("")}/><a:graphic><a:graphicData><a:blip r:embed="pic"/></a:graphicData></a:graphic></wp:${anchor ? "anchor" : "inline"}></w:drawing></w:r><w:r><w:t>After${index}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="pic" Target="media/pic.png"/></Relationships>'),
    "word/media/pic.png": encodePng({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255)})
  });
}
function inspect(output: Uint8Array, input: Uint8Array, metadata: {title?: string; descr?: string}[], names = metadata.map((_, index) => index ? `Image${index + 1}` : "Filename is not the title")) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, metadata.length);
  for (const [index, frame] of frames.entries()) {
    for (const [source, target] of [["title", "title"], ["descr", "desc"]] as const) {
      const fields = frame.children.filter(node => node.localName === target);
      const expected = metadata[index]![source];
      assert.deepEqual(fields.map(node => text(node)), expected ? [expected] : [], `picture ${index} ${source}`);
      if (fields.length) assert.equal(fields[0]!.name, `svg:${target}`);
    }
    assert.equal(attr(frame, "name"), names[index]);
    assert.equal(attr(frame, "width"), "48pt");
    assert.equal(attr(frame, "height"), "24pt");
    const image = frame.children.find(node => node.localName === "image")!;
    assert.deepEqual(entries.get(attr(image, "href")!), readZipArchiveEntries(input).get("word/media/pic.png"));
  }
  assert.equal(nodes.filter(node => node.localName === "p").map(node => text(node, true)).join(""), metadata.map((_, index) => `Before${index}After${index}`).join(""));
}
// Exact frame-name sequences recorded from Writer WASM 24.8.8.0.0 via
// @matbee/libreoffice-converter 2.7.2. The temporary generated name remains
// occupied during SetFlyName, then becomes available after a successful rename.
const nameCases: {label: string; input: (string | undefined)[]; output: string[]}[] = [
  {label: "single", input: ["Filename is not the title"], output: ["Filename is not the title"]},
  {label: "duplicate", input: Array(3).fill("Filename is not the title"), output: ["Filename is not the title", "Image2", "Image3"]},
  {label: "unique", input: ["Filename is not the title0", "Filename is not the title1", "Filename is not the title2"], output: ["Filename is not the title0", "Filename is not the title1", "Filename is not the title2"]},
  {label: "unnamed", input: [undefined, undefined, undefined], output: ["Image1", "Image2", "Image3"]},
  {label: "reserved first", input: ["Image2", "Image2", undefined], output: ["Image2", "Image3", "Image1"]},
  {label: "reserved later", input: ["Logo", "Logo", "Image2"], output: ["Logo", "Image2", "Image3"]},
  {label: "duplicate Unicode", input: ["Příloha Ⅲ", "Příloha Ⅲ", "Blue & Gold"], output: ["Příloha Ⅲ", "Image2", "Blue & Gold"]},
  {label: "empty", input: ["", "", ""], output: ["Image1", "Image2", "Image3"]}
];
for (const entry of nameCases) it(`matches recorded DOCX picture frame names (${entry.label})`, async () => {
  const metadata = entry.input.map((_, index) => ({title: `Title ${index}`, descr: `Description ${index}`}));
  const input = document(metadata, false, entry.input), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, metadata, entry.output);
  assert.deepEqual(input, original);
});
it("compares retained picture names across chunks without losing whitespace or Unicode", async t => {
  const name = "a".repeat(16383) + "🟥<&\t\r\nRésumé\r";
  const metadata = Array.from({length: 4}, (_, index) => ({title: `Title ${index}`, descr: `Description ${index}`}));
  const input = document(metadata, false, [name, name, name + "!", undefined]), original = input.slice();
  const files = new Map([["/source.docx", input]]), read = PagedStorage.prototype.read;
  t.mock.method(PagedStorage.prototype, "read", function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384);
    return read.call(this, position, length);
  });
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, metadata, [name, "Image2", name + "!", "Image1"]);
  assert.deepEqual(input, original);
});
for (const anchor of [false, true]) it(`retains exact DOCX picture titles and descriptions in ODT (${anchor ? "anchored" : "inline"})`, async () => {
  const input = document(cases, anchor), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, cases);
  assert.deepEqual(input, original);
});
for (const mode of ["file", "command", "input limit", "output limit", "storage", "cancel storage", "name storage", "cancel name storage", "publish"] as const) it(`streams picture titles and descriptions with bounded IO and atomic output (${mode})`, async t => {
  // Split UTF-8 and CRLF across the retained reader's 16 KiB chunks.
  const metadata = [
    {title: "a".repeat(16383) + "🟥<&\t\r\nRésumé\r".repeat(100), descr: "b".repeat(16383) + "第一行 & second <line>\r\nFinal 🟥 line.\t\r".repeat(100)},
    {title: "a".repeat(16383) + "\r\n🟥 end", descr: "b".repeat(16383) + "\r\n終"}
  ];
  const input = document(metadata), saved = encode("previous ODT"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const scratch = new Set<unknown>(), failure = new Error(mode);
  let diagnostic = "", injected = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if ((mode === "name storage" || mode === "cancel name storage") ? decode(bytes) === "Image2" : decode(bytes).includes("<svg:desc>")) {
      injected = true;
      if (mode === "storage" || mode === "name storage") throw failure;
      if (mode === "cancel storage" || mode === "cancel name storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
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
      inspect(await readFuseFile(backing, "/source.odt"), input, metadata);
    } else {
      if (mode === "storage" || mode === "name storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(`conversion failed: ${mode}`), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel storage" || mode === "cancel name storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(injected);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
