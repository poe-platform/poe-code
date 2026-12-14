import assert from "node:assert/strict";
import {it} from "node:test";
import {encodePng} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
// Recorded Writer output anchors page-relative floating pictures to text characters.
function document(page: number, x = 108, y = 144) {
  const encode = (value: string) => new TextEncoder().encode(value);
  const drawing = `<w:r><w:drawing><wp:anchor simplePos="0" behindDoc="0" layoutInCell="1" allowOverlap="1"><wp:positionH relativeFrom="page"><wp:posOffset>${x * 12700}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${y * 12700}</wp:posOffset></wp:positionV><wp:extent cx="609600" cy="304800"/><wp:wrapNone/><a:graphic><a:graphicData><a:blip r:embed="pic"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
  const body = [1, 2, 3].map(n => `<w:p><w:pPr>${n > 1 ? "<w:pageBreakBefore/>" : ""}</w:pPr><w:r><w:t>Page ${n}</w:t></w:r>${n === page ? drawing : ""}</w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="pic" Target="media/pic.png"/></Relationships>'),
    "word/media/pic.png": encodePng({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255)})
  });
}
function inspect(output: Uint8Array, input: Uint8Array, page: number, x = 108, y = 144) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "anchor-type"), "char");
  assert.equal(attr(frame, "anchor-page-number"), undefined);
  assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
  assert.equal(attr(frame, "x"), `${x}pt`); assert.equal(attr(frame, "y"), `${y}pt`);
  // Recorded LibreOffice WASM 2.7.2 resolves explicit offsets only with these
  // orientations. A real named graphic parent also preserves the frame bounds.
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"));
  const properties = style?.children.find(node => node.localName === "graphic-properties");
  assert.ok(properties, "floating picture must declare page-relative positioning");
  assert.equal(attr(properties, "horizontal-pos"), "from-left");
  assert.equal(attr(properties, "horizontal-rel"), "page");
  assert.equal(attr(properties, "vertical-pos"), "from-top");
  assert.equal(attr(properties, "vertical-rel"), "page");
  assert.equal(attr(properties, "wrap"), "run-through");
  assert.equal(attr(properties, "run-through"), "foreground");
  for (const side of ["left", "top", "right", "bottom"]) assert.equal(attr(properties, `margin-${side}`), "0pt");
  const namedStyles = [...elements(parseXml(decode(entries.get("styles.xml"))))];
  assert.ok(namedStyles.some(node => node.localName === "style" && attr(node, "family") === "graphic" && attr(node, "name") === attr(style!, "parent-style-name")));
  const paragraphs = nodes.filter(node => node.localName === "p");
  let currentPage = 1;
  for (const paragraph of paragraphs) {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
    if (style?.children.some(node => attr(node, "break-before") === "page")) currentPage++;
    if ([...elements(paragraph)].includes(frame)) assert.equal(currentPage, page);
  }
  assert.equal(currentPage, 3);
  const image = frame.children.find(node => node.localName === "image")!;
  assert.deepEqual(entries.get(attr(image, "href")!), readZipArchiveEntries(input).get("word/media/pic.png"));
  const text = (node: XmlElement): string => node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1)) : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  assert.deepEqual(paragraphs.map(text).filter(Boolean), ["Page 1", "Page 2", "Page 3"]);
}
for (const page of [1, 2, 3]) for (const [x, y] of [[108, 144], [180, 216]] as const) it(`keeps floating picture on text page ${page} at ${x},${y}`, async () => {
  const input = document(page, x, y), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, page, x, y);
  assert.deepEqual(input, original);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps floating-picture ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(3), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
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
      inspect(await readFuseFile(backing, "/source.odt"), input, 3);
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
