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
function document(page: number, x = 108, y = 144, behindDoc = "0", insertedPage = false, horizontal = "page", margin = 72, vertical = "page") {
  const encode = (value: string) => new TextEncoder().encode(value);
  const drawing = `<w:r><w:drawing><wp:anchor simplePos="0" behindDoc="${behindDoc}" layoutInCell="1" allowOverlap="1"><wp:positionH relativeFrom="${horizontal}"><wp:posOffset>${x * 12700}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="${vertical}"><wp:posOffset>${y * 12700}</wp:posOffset></wp:positionV><wp:extent cx="609600" cy="304800"/><wp:wrapNone/><a:graphic><a:graphicData><a:blip r:embed="pic"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
  const body = (insertedPage ? [0, 1, 2, 3] : [1, 2, 3]).map(n => `<w:p><w:pPr>${n > (insertedPage ? 0 : 1) ? "<w:pageBreakBefore/>" : ""}</w:pPr><w:r><w:t>Page ${n}</w:t></w:r>${n === page ? drawing : ""}</w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="${margin * 20}" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="pic" Target="media/pic.png"/></Relationships>'),
    "word/media/pic.png": encodePng({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255)})
  });
}
function inspect(output: Uint8Array, input: Uint8Array, page: number, x = 108, y = 144, behindDoc = "0", insertedPage = false, horizontal = "page", margin = 72, vertical = "page") {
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
  assert.equal(attr(properties, "horizontal-rel"), horizontal === "margin" ? "page-content" : "page");
  assert.equal(attr(properties, "vertical-pos"), "from-top");
  assert.equal(attr(properties, "vertical-rel"), vertical);
  assert.equal(attr(properties, "wrap"), "run-through");
  assert.equal(attr(properties, "run-through"), ["1", "true"].includes(behindDoc) ? "background" : "foreground");
  for (const side of ["left", "top", "right", "bottom"]) assert.equal(attr(properties, `margin-${side}`), "0pt");
  const namedStyles = [...elements(parseXml(decode(entries.get("styles.xml"))))];
  assert.ok([...nodes, ...namedStyles].some(node => node.localName === "page-layout-properties" && attr(node, "margin-left") === `${margin}pt`));
  assert.ok(namedStyles.some(node => node.localName === "style" && attr(node, "family") === "graphic" && attr(node, "name") === attr(style!, "parent-style-name")));
  const paragraphs = nodes.filter(node => node.localName === "p");
  assert.equal(paragraphs.length, insertedPage ? 4 : 3, "pictures must not invent paragraphs");
  const owner = paragraphs.find(paragraph => [...elements(paragraph)].includes(frame))!;
  assert.ok(owner.children.includes(frame), "floating frame is a sibling of the authored text");
  let currentPage = 1;
  for (const paragraph of paragraphs) {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
    if (style?.children.some(node => attr(node, "break-before") === "page")) currentPage++;
    if ([...elements(paragraph)].includes(frame)) assert.equal(currentPage, page);
  }
  assert.equal(currentPage, insertedPage ? 4 : 3);
  const image = frame.children.find(node => node.localName === "image")!;
  assert.deepEqual(entries.get(attr(image, "href")!), readZipArchiveEntries(input).get("word/media/pic.png"));
  const text = (node: XmlElement): string => node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1)) : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  assert.equal(text(owner), `Page ${insertedPage ? page - 1 : page}`, "picture belongs to its authored paragraph");
  assert.deepEqual(paragraphs.map(text).filter(Boolean), (insertedPage ? ["Page 0", "Page 1", "Page 2", "Page 3"] : ["Page 1", "Page 2", "Page 3"]));
}
for (const page of [1, 2, 3]) for (const [x, y] of [[108, 144], [180, 216]] as const) it(`keeps floating picture on text page ${page} at ${x},${y}`, async () => {
  const input = document(page, x, y), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, page, x, y);
  assert.deepEqual(input, original);
});
// Recorded LibreOffice WASM 2.7.2 controls: page 1/2, overlapping/nonoverlapping,
// both OOXML spellings. Paint order is the only changed ODT property.
for (const page of [1, 2]) for (const y of [76, 144]) it(`keeps floating picture paint order on text page ${page} at 96,${y}`, async () => {
  let foreground: string | undefined;
  for (const behindDoc of ["0", "false", "1", "true"]) {
    const input = document(page, 96, y, behindDoc), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get("/source.odt")!;
    inspect(output, input, page, 96, y, behindDoc);
    const content = decode(readZipArchiveEntries(output).get("content.xml"));
    foreground ??= content;
    assert.equal(content.replace('style:run-through="background"', 'style:run-through="foreground"'), foreground);
    assert.deepEqual(input, original);
  }
});
for (const [horizontal, vertical] of [["page", "page"], ["margin", "page"], ["page", "paragraph"]] as const) for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps floating-picture ODT IO bounded and publication atomic (${horizontal}, ${vertical}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(3, 108, 144, "0", false, horizontal, 72, vertical), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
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
      inspect(await readFuseFile(backing, "/source.odt"), input, 3, 108, 144, "0", false, horizontal, 72, vertical);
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

for (const horizontal of ["page", "margin"]) it(`keeps a background picture with its text when a page is inserted before it (${horizontal})`, async () => {
  const input = document(2, 96, 76, "true", true, horizontal), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, 3, 96, 76, "true", true, horizontal);
});

it("keeps unsupported background anchor forms and RTF exports atomic", async () => {
  const valid = document(1, 96, 76, "true"), saved = new TextEncoder().encode("previous output");
  for (const [before, after] of [
    ['relativeFrom="page"', 'relativeFrom="column"'],
    ['<wp:posOffset>1219200</wp:posOffset>', '<wp:align>center</wp:align>'],
    ['<wp:wrapNone/>', '<wp:wrapSquare/>'],
    ['<wp:wrapNone/>', '<wp:wrapTight><wp:wrapPolygon/></wp:wrapTight>'],
    ['<wp:wrapNone/>', ''],
    ['simplePos="0"', 'simplePos="1"'],
    ['behindDoc="true"', 'behindDoc="invalid"'],
    ['1219200', '1.5'],
    ['1219200', '2147483648'],
    ['1219200', '1'.repeat(100)],
    ['<w:body>', '<w:body><w:tbl><w:tr><w:tc>']
  ]) {
    const entries = readZipArchiveEntries(valid);
    let xml = decode(entries.get("word/document.xml")).replace(before!, after!);
    if (before === "<w:body>") xml = xml.replace('<w:sectPr>', '</w:tc></w:tr></w:tbl><w:sectPr>');
    entries.set("word/document.xml", new TextEncoder().encode(xml));
    const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1, after);
    assert.match(result.stderr, /Unsupported DOCX floating picture/);
    assert.deepEqual(files.get("/source.odt"), saved);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.equal(files.size, 2);
  }
  const files = new Map([["/source.docx", valid], ["/source.rtf", saved]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Unsupported DOCX-to-RTF positioned or transformed image/);
  assert.deepEqual(files.get("/source.rtf"), saved);
  assert.deepEqual(files.get("/source.docx"), valid);
  assert.equal(files.size, 2);
});

// Recorded LibreOffice WASM 2.7.2 controls resolve horizontal margin offsets
// against page-content. Editing the left margin moves only margin-relative images.
for (const page of [1, 2]) for (const margin of [72, 108, 144]) it(`retains editable horizontal picture offsets on page ${page} with ${margin}pt margin`, async () => {
  let pageContent: string | undefined;
  for (const horizontal of ["page", "margin"]) {
    const input = document(page, 96, 144, "0", false, horizontal, margin), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get("/source.odt")!;
    inspect(output, input, page, 96, 144, "0", false, horizontal, margin);
    const content = decode(readZipArchiveEntries(output).get("content.xml"));
    pageContent ??= content;
    assert.equal(content.replace('style:horizontal-rel="page-content"', 'style:horizontal-rel="page"'), pageContent);
    assert.deepEqual(input, original);
  }
});

for (const format of ["rtf", "odt"]) it(`rejects unsupported margin-relative image placement atomically (${format})`, async () => {
  const entries = readZipArchiveEntries(document(1, 96, 144, "0", false, "margin"));
  if (format === "odt") entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml"))
    .replace("<w:body>", "<w:body><w:tbl><w:tr><w:tc>").replace("<w:sectPr>", "</w:tc></w:tr></w:tbl><w:sectPr>")));
  const input = createStoredZipArchive(Object.fromEntries(entries)), saved = new TextEncoder().encode("previous output"), files = new Map([["/source.docx", input], [`/source.${format}`, saved]]);
  const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, format === "rtf" ? /Unsupported DOCX-to-RTF positioned or transformed image/ : /Unsupported DOCX floating picture: margin-relative table image/);
  assert.deepEqual(files.get(`/source.${format}`), saved);
  assert.deepEqual(files.get("/source.docx"), input);
  assert.equal(files.size, 2);
});

// Recorded LibreOffice WASM 2.7.2 controls keep the picture on page 1 after
// break-after=page is applied only to its owner, and delete it with that owner.
for (const vertical of ["page", "paragraph"]) for (const before of [0, 2]) for (const y of [24, 72]) it(`retains floating-picture ownership for recorded paragraph edits (${vertical}, ${before}, ${y})`, async () => {
  const entries = readZipArchiveEntries(document(1, 108, y, "0", false, "page", 72, vertical));
  const preceding = Array.from({length: before}, (_, i) => `<w:p><w:r><w:t>Earlier paragraph ${i + 1}</w:t></w:r></w:p>`).join("");
  entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml")).replace("<w:body>", `<w:body>${preceding}`)));
  const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  const body = nodes.find(node => node.localName === "body")!.children[0]!;
  const owner = body.children[before]!;
  const frame = nodes.find(node => node.localName === "frame")!;
  assert.equal(body.children.length, before + 3, "no invented picture-only paragraph");
  assert.ok(owner.children.includes(frame), "the authored paragraph directly owns its frame");
  assert.equal(attr(frame, "x"), "108pt"); assert.equal(attr(frame, "y"), `${y}pt`);
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  assert.equal(attr(properties, "vertical-rel"), vertical);
  assert.equal(attr(properties, "vertical-pos"), "from-top");
  assert.equal(attr(properties, "horizontal-rel"), "page");
  assert.equal(attr(frame, "anchor-type"), "char");
  assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
  const output = readZipArchiveEntries(files.get("/source.odt")!);
  const image = frame.children.find(node => node.localName === "image")!;
  assert.deepEqual(output.get(attr(image, "href")!), entries.get("word/media/pic.png"));
  const text = (node: XmlElement): string => node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1)) : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  assert.deepEqual(body.children.map(text), [...Array.from({length: before}, (_, i) => `Earlier paragraph ${i + 1}`), "Page 1", "Page 2", "Page 3"]);
  body.children.splice(before, 1);
  assert.equal([...elements(body)].filter(node => node.localName === "frame").length, 0, "deleting the paragraph removes its picture");
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const flow of ["[IMAGE]Page 1", "Before [IMAGE] After", "[IMAGE]", "Before [IMAGE][IMAGE] After"]) it(`retains floating pictures at their authored text range: ${flow}`, async () => {
  const entries = readZipArchiveEntries(document(1));
  const source = decode(entries.get("word/document.xml"));
  const drawing = source.slice(source.indexOf("<w:r><w:drawing>"), source.indexOf("</w:drawing></w:r>") + "</w:drawing></w:r>".length);
  const paragraph = `<w:p>${flow.split("[IMAGE]").map(text => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`).join(drawing)}</w:p>`;
  entries.set("word/document.xml", new TextEncoder().encode(source.slice(0, source.indexOf("<w:p>")) + paragraph + source.slice(source.indexOf("</w:p>") + 6)));
  const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  const paragraphs = nodes.filter(node => node.localName === "p");
  const text = (node: XmlElement): string => node.localName === "frame" ? "[IMAGE]" : node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1))
    : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  assert.deepEqual(paragraphs.map(text), [flow, "Page 2", "Page 3"]);
  assert.equal(paragraphs[0]!.children.filter(node => node.localName === "frame").length, flow.split("[IMAGE]").length - 1);
});

for (const format of ["rtf", "odt"]) it(`rejects unsupported paragraph-relative image placement atomically (${format})`, async () => {
  const entries = readZipArchiveEntries(document(1, 108, 24, "0", false, "page", 72, "paragraph"));
  if (format === "odt") entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml"))
    .replace("<w:body>", "<w:body><w:tbl><w:tr><w:tc>").replace("<w:sectPr>", "</w:tc></w:tr></w:tbl><w:sectPr>")));
  const input = createStoredZipArchive(Object.fromEntries(entries)), saved = new TextEncoder().encode("previous output"), files = new Map([["/source.docx", input], [`/source.${format}`, saved]]);
  const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, format === "rtf" ? /Unsupported DOCX-to-RTF positioned or transformed image/ : /Unsupported DOCX floating picture: paragraph-relative table image/);
  assert.deepEqual(files.get(`/source.${format}`), saved);
  assert.deepEqual(files.get("/source.docx"), input);
  assert.equal(files.size, 2);
});

it("keeps malformed paragraph-relative offsets and unsupported anchor modes atomic", async () => {
  const valid = document(1, 108, 24, "0", false, "page", 72, "paragraph"), saved = new TextEncoder().encode("previous ODT");
  for (const [before, after] of [
    ['<wp:posOffset>304800</wp:posOffset>', '<wp:align>top</wp:align>'],
    ['304800</wp:posOffset>', '1.5</wp:posOffset>'],
    ['304800</wp:posOffset>', '2147483648</wp:posOffset>'],
    ['304800</wp:posOffset>', `${"1".repeat(100)}</wp:posOffset>`],
    ['<wp:positionV relativeFrom="paragraph">', '<wp:positionV relativeFrom="paragraph" relativeFrom="page">'],
    ['<wp:wrapNone/>', '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:wrapNone/>'],
    ['relativeFrom="paragraph"', 'relativeFrom="line"'],
    ['relativeFrom="paragraph"', 'relativeFrom="margin"'],
    ['relativeFrom="page"', 'relativeFrom="paragraph"'],
    ['<wp:wrapNone/>', '<wp:wrapSquare/>'],
    ['simplePos="0"', 'simplePos="1"']
  ]) {
    const entries = readZipArchiveEntries(valid);
    entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml")).replace(before!, after!)));
    const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1, after);
    assert.deepEqual(files.get("/source.odt"), saved);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.equal(files.size, 2);
  }
});
