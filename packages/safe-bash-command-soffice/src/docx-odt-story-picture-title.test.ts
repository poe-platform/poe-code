import assert from "node:assert/strict";
import {it} from "node:test";
import {encodePng} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseDocxStories} from "./docx-stories.js";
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
  {title: "Revenue <growth> & costs"}, {title: "Résumé Δ", descr: "Unicode 🟥 café\nsecond line"},
  {}, {title: "", descr: ""}, {descr: "Exact alternative <&> text"}, {title: "", descr: "Not a title"},
  {title: "  spaced\tline\nnext  "}, {title: "Title only", descr: ""}
];
function document(metadata: {title?: string; descr?: string}[]) {
  const namespaces = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const entries: Record<string, Uint8Array> = {
    "word/document.xml": encode(`<w:document ${namespaces}><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="header" Type="${r}/header" Target="header.xml"/><Relationship Id="footer" Type="${r}/footer" Target="footer.xml"/></Relationships>`),
    "word/media/pic.png": encodePng({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255)})
  };
  for (const kind of ["header", "footer"]) {
    const pictures = metadata.map((entry, index) => `<w:p><w:r><w:t>Before${index}</w:t><w:drawing><wp:inline><wp:extent cx="152400" cy="76200"/><wp:docPr id="${index + 1}" name="Filename is not the title"${Object.entries(entry).map(([key, value]) => ` ${key}="${escape(value)}"`).join("")}/><a:graphic><a:graphicData><a:blip r:embed="pic"/></a:graphicData></a:graphic></wp:inline></w:drawing><w:t>After${index}</w:t></w:r></w:p>`).join("");
    const tag = kind === "header" ? "hdr" : "ftr";
    entries[`word/${kind}.xml`] = encode(`<w:${tag} ${namespaces}>${pictures}</w:${tag}>`);
    entries[`word/_rels/${kind}.xml.rels`] = encode(`<Relationships><Relationship Id="pic" Type="${r}/image" Target="media/pic.png"/></Relationships>`);
  }
  return createStoredZipArchive(entries);
}
function inspect(output: Uint8Array, input: Uint8Array, metadata: {title?: string; descr?: string}[]) {
  const entries = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  assert.equal(content.filter(node => node.localName === "frame").length, 0);
  assert.equal(content.filter(node => node.localName === "p").map(node => text(node)).join(""), "Body");
  const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  for (const kind of ["header", "footer"]) {
    const story = styles.find(node => node.localName === kind)!;
    const nodes = [...elements(story)], frames = nodes.filter(node => node.localName === "frame");
    assert.equal(frames.length, metadata.length);
    for (const [index, frame] of frames.entries()) {
      const fields = frame.children.filter(node => node.localName === "title");
      assert.deepEqual(fields.map(node => text(node)), metadata[index]!.title ? [metadata[index]!.title] : [], `${kind} picture ${index} title`);
      if (fields.length) assert.equal(fields[0]!.name, "svg:title");
      const descriptions = frame.children.filter(node => node.localName === "desc");
      assert.deepEqual(descriptions.map(node => text(node)), metadata[index]!.descr ? [metadata[index]!.descr] : [], `${kind} picture ${index} description`);
      if (descriptions.length) assert.equal(descriptions[0]!.name, "svg:desc");
      const image = frame.children.find(node => node.localName === "image")!;
      assert.deepEqual(entries.get(attr(image, "href")!), readZipArchiveEntries(input).get("word/media/pic.png"));
    }
    assert.equal(nodes.filter(node => node.localName === "p").map(node => text(node, true)).join(""), metadata.map((_, index) => `Before${index}After${index}`).join(""));
  }
}
it("retains exact header/footer picture titles and descriptions in the synchronous story reader", () => {
  const entries = readZipArchiveEntries(document(cases));
  const stories = parseDocxStories(parseXml(decode(entries.get("word/document.xml"))), entries, 612, 792)!;
  for (const kind of ["header", "footer"] as const) {
    const pictures = stories[0]![kind].filter(part => "image" in part);
    assert.deepEqual(pictures.map(part => part.title ? decode(part.title) : undefined), cases.map(entry => entry.title || undefined));
    assert.deepEqual(pictures.map(part => part.description ? decode(part.description) : undefined), cases.map(entry => entry.descr || undefined));
  }
});
it("retains exact header/footer picture titles and descriptions in async ODT conversion", async () => {
  const input = document(cases), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, cases);
  assert.deepEqual(input, original);
});
for (const mode of ["file", "command", "input limit", "output limit", "storage", "cancel storage", "publish"] as const) it(`streams header/footer picture metadata with bounded IO and atomic output (${mode})`, async t => {
  // Split UTF-8 and CRLF across the retained reader's 16 KiB chunks.
  const metadata = [
    {title: "a".repeat(16383) + "🟥<&\t\r\nRésumé\r".repeat(100), descr: "d".repeat(16383) + "🟥<&\t\r\nRésumé\r".repeat(100)},
    {title: "a".repeat(16383) + "\r\n🟥 end", descr: "b".repeat(16383) + "\r\n終"}
  ];
  const input = document(metadata), saved = encode("previous ODT"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const scratch = new Set<unknown>(), failure = new Error(mode);
  let diagnostic = "", injected = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<svg:desc>")) {
      injected = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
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
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(injected);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
