import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-legacy-bullet.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.name === name);
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(c => c.kind === "element" ? paragraphText(c) : c.kind === "text" || c.kind === "cdata" ? c.text : "").join("");
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "file" | "sync" | "command" | "async") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", target, "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get(`/input.${target}`)! : await readFuseFile(fs, `/input.${target}`);
  } finally {await fs.destroy();}
}

function inspectDocx(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.ok(parts.has("word/numbering.xml"), "native numbering part");
  const numbering = parseXml(decode(parts.get("word/numbering.xml")));
  const rels = parseXml(decode(parts.get("word/_rels/document.xml.rels")));
  assert.ok(rels.children.some(n => attr(n, "Target") === "numbering.xml" && attr(n, "Type")?.endsWith("/numbering")));
  assert.ok(parseXml(decode(parts.get("[Content_Types].xml"))).children.some(n => attr(n, "PartName") === "/word/numbering.xml"));
  const body = child(parseXml(decode(parts.get("word/document.xml"))), "w:body")!;
  return body.children.filter(n => n.name === "w:p").map(p => {
    const text = [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("");
    const properties = child(child(p, "w:pPr"), "w:numPr");
    if (!properties) return {text};
    const id = attr(child(properties, "w:numId"), "w:val");
    const num = numbering.children.find(n => n.name === "w:num" && attr(n, "w:numId") === id);
    const definition = numbering.children.find(n => n.name === "w:abstractNum" && attr(n, "w:abstractNumId") === attr(child(num, "w:abstractNumId"), "w:val"));
    const level = definition?.children.find(n => n.name === "w:lvl" && attr(n, "w:ilvl") === attr(child(properties, "w:ilvl"), "w:val"));
    assert.ok(level, "paragraph references a defined list level");
    return {text, id, format: attr(child(level, "w:numFmt"), "w:val"), label: attr(child(level, "w:lvlText"), "w:val"), font: attr(child(child(level, "w:rPr"), "w:rFonts"), "w:ascii")};
  });
}

// Clean inputs and native list metadata recorded with LibreOffice WASM
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Geometry, cached pntext, nondefault starts and decimal affixes have separate coverage.
for (const sample of cases) for (const route of sample.target === "odt" ? ["file"] as const : ["file", "sync"] as const)
it(`imports recorded legacy bullets into ${sample.target} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target === "docx") {
    const paragraphs = inspectDocx(output);
    assert.deepEqual(paragraphs.map(p => p.text), sample.paragraphs);
    assert.deepEqual(paragraphs.map(p => p.label), [sample.label, sample.label, undefined]);
    assert.deepEqual(paragraphs.map(p => p.format), ["bullet", "bullet", undefined]);
    assert.deepEqual(paragraphs.map(p => p.font), [sample.font, sample.font, undefined]);
    assert.equal(paragraphs[0]!.id, paragraphs[1]!.id);
  } else if (sample.target === "odt") {
    const parts = readZipArchiveEntries(output), root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
    const nodes = [...elements(root)], body = nodes.find(n => n.name === "office:text")!;
    const list = body.children.find(n => n.name === "text:list");
    assert.ok(list, "native ODT list");
    const styles = [...nodes, ...elements(parseXml(decode(parts.get("styles.xml"))))];
    const style = styles.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"));
    assert.equal(attr(child(style, "text:list-level-style-bullet"), "text:bullet-char"), sample.label);
    assert.equal(list.children.filter(n => n.name === "text:list-item").length, 2);
    assert.deepEqual(nodes.filter(n => n.name === "text:p").map(paragraphText), sample.paragraphs);
    assert.equal(body.children.at(-1)?.name, "text:p", "AFTER stays outside the list");
  } else {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode.trim()).join(""), sample.text);
  }
});

for (const route of ["command", "async"] as const) it(`renders legacy bullet text through ${route}`, async () => {
  assert.equal(decode(await convert(cases[0]!.rtf, "txt", route)), "    • First item.\n    • Second item.\nAFTER.\n");
});

for (const route of ["file", "sync"] as const) it(`decodes legacy bullet Unicode and keeps its font separate from body text (${route})`, async () => {
  const input = String.raw`{\rtf1\dntblnsbdb{\fonttbl{\f0 Calibri;}{\f1 Times New Roman;}}\pard\f0{\*\pn\pnlvlblt\pnf1{\pntxtb\uc2\u8226??}}First\par\pard\f0{\*\pn\pnlvlblt\pnf0{\pntxtb\'b7}}Second\par\pard AFTER\par}`;
  const output = await convert(input, "docx", route), paragraphs = inspectDocx(output);
  assert.deepEqual(paragraphs.map(p => p.text), ["First", "Second", "AFTER"]);
  assert.deepEqual(paragraphs.map(p => p.label), ["•", "·", undefined]);
  assert.deepEqual(paragraphs.map(p => p.font), ["Times New Roman", "Calibri", undefined]);
  const body = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")));
  for (const font of [...elements(body)].filter(n => n.name === "w:rFonts")) {
    assert.equal(attr(font, "w:ascii") ?? "Calibri", "Calibri");
    assert.equal(attr(font, "w:cs"), "Noto Sans");
  }
});

for (const route of ["file", "sync"] as const) it(`keeps legacy bullets, decimal counters and modern lists independent (${route})`, async () => {
  const input = String.raw`{\rtf1\dntblnsbdb{\*\listtable{\list{\listlevel\levelnfc0\levelstartat7}\listid0}}{\*\listoverridetable{\listoverride\listid0\ls1}}\pard{\*\pn\pnlvlbody\pndec{\pntxta.}}One\par\pard{\*\pn\pnlvlblt{\pntxtb\u8226?}}Bullet\par{\pard GAP\par}Bullet2\par\pard\ls1 Modern\par\pard{\*\pn\pnlvlbody\pndec{\pntxta.}}Two\par\pard AFTER\par}`;
  assert.equal(decode(await convert(input, "txt", route)), "    1. One\n    • Bullet\nGAP\n    • Bullet2\n    7. Modern\n    2. Two\nAFTER\n");
});

for (const failure of ["cancel", "output-limit", "publish"] as const)
it(`keeps legacy bullet output atomic and releases storage on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = encode(cases[0]!.rtf), previous = encode("previous DOCX"), handles = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('<w:numFmt w:val="bullet"')) {serialized = true; if (failure === "cancel") controller.abort(reason);}
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "publish") throw reason; return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
      filesystem, signal: controller.signal, ...sinks, limits: failure === "output-limit" ? {maxOutputBytes: 100} : {}
    }), error => failure === "output-limit" ? error instanceof RangeError : error === reason);
    if (failure === "cancel") assert.ok(serialized);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const) it(`bounds legacy label decoding and ignores hidden definitions (${route})`, async () => {
  const source = String.raw`{\rtf1\dntblnsbdb{\info{\*\pn\pnlvlblt{\pntxtb\u8226?}}}AFTER\par}`;
  assert.equal(decode(await convert(source, "txt", route)), "AFTER\n");
  const long = String.raw`{\rtf1{\*\pn\pnlvlblt{\pntxtb ` + "x".repeat(258) + "}}Body}";
  await assert.rejects(convert(long, "docx", route), /RTF list label exceeds 255 characters/);
});

for (const target of ["docx", "odt"] as const) it(`retains native legacy bullets when reopening ${target}`, async () => {
  const sample = cases.find(c => c.target === target)!;
  const output = await convert(sample.rtf, target, "command"), files = new Map([[`/input.${target}`, output]]);
  const format = target === "odt" ? "docx" : "odt";
  const result = await runSofficeCli(["--convert-to", format, `/input.${target}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  if (format === "docx") {
    const paragraphs = inspectDocx(files.get("/input.docx")!);
    assert.deepEqual(paragraphs.map(p => p.text), sample.paragraphs);
    assert.deepEqual(paragraphs.map(p => p.label), ["•", "•", undefined]);
  } else {
    const parts = readZipArchiveEntries(files.get("/input.odt")!);
    const root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
    assert.deepEqual([...elements(root)].filter(n => n.name === "text:p").map(paragraphText), sample.paragraphs);
    assert.equal([...elements(root)].filter(n => n.name === "text:list-item").length, 2);
    assert.ok([...elements(root), ...elements(parseXml(decode(parts.get("styles.xml"))))].some(n => n.name === "text:list-level-style-bullet" && attr(n, "text:bullet-char") === "•"));
  }
});
