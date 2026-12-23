import assert from "node:assert/strict";
import {it} from "node:test";
import {PDFDocument, PDFName} from "pdf-lib";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-bookmarks.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
type Route = "file" | "sync" | "async" | "command";
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, from: string, to: string, route: Route = "file") {
  const original = input.slice(), files = new Map([[`/input.${from}`, input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${from}`, input);
    const args = ["--headless", "--convert-to", to, `/input.${from}`];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, `/input.${from}`), original);
    if (route === "file" || route === "command") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${from}`, `input.${to}`].sort());
    return route === "sync" || route === "async" ? files.get(`/input.${to}`)! : await readFuseFile(fs, `/input.${to}`);
  } finally {await fs.destroy();}
}
function inspect(bytes: Uint8Array, format: "docx" | "odt") {
  const parts = readZipArchiveEntries(bytes), root = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")!), {retainContent: true});
  const paragraphs: string[] = [], marks = new Map<string, {name: string; start: number; end?: number}>();
  let offset = 0;
  const walk = (node: XmlElement, parent?: XmlElement) => {
    if (node.name === "w:p" || node.name === "text:p" || node.name === "text:h") {if (paragraphs.length) offset++; paragraphs.push("");}
    const name = node.localName;
    if (["bookmarkStart", "bookmarkEnd", "bookmark", "bookmark-start", "bookmark-end"].includes(name)) {
      assert.notEqual(parent?.name, "w:r");
      const key = attr(node, format === "docx" ? "id" : "name")!;
      if (name === "bookmarkEnd" || name === "bookmark-end") {const mark = marks.get(key); assert.ok(mark); assert.equal(mark.end, undefined); mark.end = offset;}
      else {assert.ok(!marks.has(key)); marks.set(key, {name: attr(node, "name")!, start: offset, ...(name === "bookmark" ? {end: offset} : {})});}
      return;
    }
    const text = (value: string) => {offset += value.length; paragraphs[paragraphs.length - 1] += value;};
    if (node.name === "w:t") {text(node.text); return;}
    if (node.name === "text:s") {text(" ".repeat(Number(attr(node, "c") ?? 1))); return;}
    if (node.name === "text:tab" || node.name === "w:tab") {text("\t"); return;}
    if (node.name === "text:line-break" || node.name === "w:br") {text("\n"); return;}
    for (const part of node.content) {
      if (part.kind === "element") walk(part, node);
      else if (format === "odt" && paragraphs.length && (part.kind === "text" || part.kind === "cdata")) text(part.text);
    }
  };
  const body = (node: XmlElement): XmlElement | undefined => node.name === (format === "docx" ? "w:body" : "office:text") ? node : node.children.map(body).find(Boolean);
  walk(body(root)!);
  const text = paragraphs.join("\n");
  return {paragraphs, bookmarks: [...marks.values()].map(mark => {assert.ok(mark.end !== undefined); return {...mark, rangeText: text.slice(mark.start, mark.end)};})};
}
for (const route of ["file", "sync"] as const) for (const sample of reference.cases)
for (const format of (route === "file" ? ["docx", "odt"] : ["docx"]) as readonly ("docx" | "odt")[])
it(`preserves recorded RTF bookmarks: ${sample.name} to ${format} (${route})`, async () => {
  const output = await convert(encode(sample.rtf[format]), "rtf", format, route);
  assert.deepEqual(inspect(output, format), {paragraphs: sample.paragraphs, bookmarks: sample.bookmarks});
  if (route === "file") {
    const other = format === "docx" ? "odt" : "docx";
    assert.deepEqual(inspect(await convert(output, format, other), other), {paragraphs: sample.paragraphs, bookmarks: sample.bookmarks});
  }
});
for (const route of ["async", "command"] as const) it(`exposes bookmark ranges through ${route}`, async () => {
  const sample = reference.cases.find(c => c.name === "range")!;
  assert.deepEqual(inspect(await convert(encode(sample.rtf.docx), "rtf", "docx", route), "docx"), {paragraphs: sample.paragraphs, bookmarks: sample.bookmarks});
});
for (const route of ["file", "sync"] as const) it(`keeps bookmark-only PDFs free of outlines and links (${route})`, async () => {
  const sample = reference.cases.find(c => c.name === "range")!;
  const pdf = await PDFDocument.load(await convert(encode(sample.rtf.docx), "rtf", "pdf", route));
  assert.equal(pdf.catalog.has(PDFName.of("Outlines")), false);
  for (const page of pdf.getPages()) assert.equal(page.node.Annots()?.size() ?? 0, 0);
});

for (const route of ["file", "sync"] as const) it(`preserves independently nested names and Unicode offsets (${route})`, async () => {
  // The reference renames the outer nested range; authored identities are intentional here.
  const input = encode(String.raw`{\rtf1\ansi\uc1 A\u233?{\*\bkmkstart Outer}{\b B{\*\bkmkstart Inner}C}{\*\bkmkend Inner}D{\*\bkmkend Outer}E}`);
  assert.deepEqual(inspect(await convert(input, "rtf", "docx", route), "docx"), {paragraphs: ["AéBCDE"], bookmarks: [
    {name: "Outer", start: 2, end: 5, rangeText: "BCD"}, {name: "Inner", start: 3, end: 4, rangeText: "C"}
  ]});
});
for (const format of ["docx", "odt"] as const) it(`keeps empty and paragraph-edge bookmarks in ${format}`, async () => {
  const input = encode(String.raw`{\rtf1{\*\bkmkstart Empty}{\*\bkmkend Empty}\par{\*\bkmkstart Whole}text{\*\bkmkend Whole}\par}`);
  assert.deepEqual(inspect(await convert(input, "rtf", format), format), {paragraphs: ["", "text"], bookmarks: [
    {name: "Empty", start: 0, end: 0, rangeText: ""}, {name: "Whole", start: 1, end: 5, rangeText: "text"}
  ]});
});
for (const format of ["docx", "odt"] as const) it(`decodes long escaped Unicode bookmark names once in ${format}`, async () => {
  const name = `${"name_".repeat(900)}é😀&"<`, rtfName = String.raw`${"name_".repeat(900)}\u233?\u-10179?\u-8704?&"<`;
  const input = encode(String.raw`{\rtf1\ansi\uc1 \u233?\u-10179?\u-8704? {\*\bkmkstart ${rtfName}}target{\*\bkmkend ${rtfName}} end.}`);
  const output = await convert(input, "rtf", format);
  assert.deepEqual(inspect(output, format), {paragraphs: ["é😀 target end."], bookmarks: [{name, start: 4, end: 10, rangeText: "target"}]});
});
it("ignores bookmark-looking content inside skipped destinations and keeps names out of text", async () => {
  const input = encode(String.raw`{\rtf1 Before {\*\unknown {\*\bkmkstart Hidden}secret{\*\bkmkend Hidden}}{\*\bkmkstart Target}target{\*\bkmkend Target} after.}`);
  assert.deepEqual(inspect(await convert(input, "rtf", "docx"), "docx"), {paragraphs: ["Before target after."], bookmarks: [{name: "Target", start: 7, end: 13, rangeText: "target"}]});
  assert.equal(decode(await convert(input, "rtf", "txt")).trim(), "Before target after.");
});
for (const format of ["docx", "odt"] as const) for (const mode of ["cancel", "output limit", "publish"] as const)
it(`preserves source and previous ${format} output and releases bookmark storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const input = encode(reference.cases.find(c => c.name === "cross-paragraph")!.rtf[format]), saved = encode("previous document");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${format}`, saved);
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publish") throw new Error(mode);
      if (mode === "cancel") controller.abort();
      return fs.publish!(...args);
    }
  };
  await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: backing, ...sinks, signal: controller.signal,
    limits: mode === "output limit" ? {maxOutputBytes: 1} : {}}));
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, `/input.${format}`), saved);
  assert.equal(scratch.size, 0);
});

for (const format of ["docx", "odt"] as const) it(`keeps surrounding character formatting, external links and package parts in ${format}`, async () => {
  const plain = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\f0\fs22 Before {\b bold} {\i italic} {\field{\*\fldinst HYPERLINK "https://example.com/reference"}{\fldrslt link}} after.}`;
  const marked = plain.replace("Before ", String.raw`Before {\*\bkmkstart Target}`).replace(" after.", String.raw`{\*\bkmkend Target} after.`);
  const expected = readZipArchiveEntries(await convert(encode(plain), "rtf", format));
  const actual = readZipArchiveEntries(await convert(encode(marked), "rtf", format));
  const body = format === "docx" ? "word/document.xml" : "content.xml";
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  for (const [name, bytes] of expected) if (name !== body) assert.deepEqual(actual.get(name), bytes, name);
  const characters = (bytes: Uint8Array) => {
    const result: {value: string; style: string}[] = [];
    const walk = (node: XmlElement, inherited: string) => {
      if (node.localName.startsWith("bookmark") || node.name === "w:rPr") return;
      const style = node.name === "w:r" ? JSON.stringify(node.children.find(n => n.name === "w:rPr") ?? null)
        : node.name === "text:span" || node.name === "text:a" || node.name === "w:hyperlink" ? inherited + JSON.stringify(node.attributes) : inherited;
      const text = (value: string) => {for (const character of value) result.push({value: character, style});};
      if (node.name === "w:t") {text(node.text); return;}
      if (node.name === "text:s") {text(" ".repeat(Number(attr(node, "c") ?? 1))); return;}
      for (const part of node.content) {
        if (part.kind === "element") walk(part, style);
        else if (format === "odt" && (part.kind === "text" || part.kind === "cdata")) text(part.text);
      }
    };
    walk(parseXml(decode(bytes), {retainContent: true}), ""); return result;
  };
  assert.deepEqual(characters(actual.get(body)!), characters(expected.get(body)!));
});
